// Seeded crash model (spec "Crash matrix", seeded random crash runs). Per seed: a random sequence of
// commands enqueuing effects of every class (some on serial keys) and clock ticks runs against a
// worker whose executors succeed, fail or turn ambiguous at random; the process "dies" at a random
// statement (that transaction rolls back; nothing in the process writes or executes afterwards).
// The store is reopened, recovered and drained; some unknown rows are then resolved by the owner or
// a fact. Counted: `once` re-executions, lost pending effects, and crashed `once` rows that end
// neither `unknown` nor resolved by the owner or a confirmed fact. Real process crashes on a real
// file are the crash matrix's job; this model explores many orderings cheaply.
import { Database } from "bun:sqlite";

import type { EffectId } from "@talktalk/protocol";

import { fakePorts, seededRandom } from "../../kernel/fakes.ts";
import { Interleaver } from "../../kernel/interleave.ts";
import { runRecovery } from "../recovery.ts";
import type { ExecutorResult, ProbeOutcome } from "../registry.ts";
import { Store } from "../store.ts";
import type { OutboxRow } from "../types.ts";
import { OutboxWorker } from "../worker.ts";
import { InjectedCrash } from "./faults.ts";
import { effect, enqueue, fixtureRegistry, FX, tempDb } from "./fixture.ts";

export interface CrashRun {
  readonly effects: number;
  readonly executions: number;
  readonly crashedInFlightOnce: number;
  readonly onceReexecutions: number;
  readonly lostPending: number;
  readonly unresolvedCrashedOnce: number;
}

export interface CrashModelReport extends CrashRun {
  readonly runs: number;
}

const TERMINAL = new Set(["done", "failed", "unknown", "superseded"]);
const TYPES = [FX.once, FX.idempotent, FX.probeable];

const rowsOf = (store: Store, ids: ReadonlySet<string>): OutboxRow[] =>
  [...ids].flatMap((id) => store.outbox.row(id) ?? []);

async function quiesce(store: Store, worker: OutboxWorker, mine: ReadonlySet<string>, advance: (ms: number) => void) {
  for (let round = 0; round < 12; round += 1) {
    worker.wake();
    await worker.idle();
    await store.settled();
    if (rowsOf(store, mine).every((row) => TERMINAL.has(row.status))) return;
    advance(1_000);
  }
}

/** One seeded run on `path` (shared files keep earlier runs' rows, all terminal, out of the counts). */
export async function runCrashSeed(seed: number, path = tempDb()): Promise<CrashRun> {
  const random = seededRandom(seed);
  const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(random.next() * list.length)];
  const ports = fakePorts(seed);
  const executions: string[] = [];
  const mine = new Set<string>();
  let dead = false;
  let statements = 0;
  const crashAt = 1 + Math.floor(random.next() * 40);

  const fixtureFor = () => {
    const fixture = fixtureRegistry();
    fixture.controls.outcome = (): ExecutorResult => {
      const roll = random.next();
      return roll < 0.6 ? { kind: "completed" } : roll < 0.75 ? { kind: "failed" } : { kind: "ambiguous" };
    };
    fixture.controls.probe = (): ProbeOutcome =>
      pick<ProbeOutcome>([{ kind: "confirmed" }, { kind: "not_confirmed" }, { kind: "probe_error" }]) ?? {
        kind: "confirmed",
      };
    // An executor invoked after the crash never ran: the process is gone.
    fixture.controls.onExecute = (execution) => {
      if (!dead) executions.push(execution.id);
    };
    return fixture;
  };

  const store = Store.open({
    path,
    registry: fixtureFor().registry,
    ports,
    hooks: {
      volatileForTests: true,
      afterStatement: () => {
        statements += 1;
        if (dead || statements === crashAt) {
          dead = true;
          throw new InjectedCrash("process died");
        }
      },
    },
  });
  await runRecovery(store).catch(() => undefined);
  const worker = new OutboxWorker(store, { id: "w1" });
  worker.start();
  const sched = new Interleaver(seed);
  const commands = 2 + Math.floor(random.next() * 4);
  for (let i = 0; i < commands; i += 1) {
    const key = pick([undefined, `attempt:A:${seed}`, `attempt:B:${seed}`]);
    const spec = effect(pick(TYPES) ?? FX.once, `s${seed}e${i}`, key === undefined ? {} : { serialKey: key });
    const id: EffectId = ports.ids.id("effect");
    sched.spawn(`enqueue#${i}`, async () => {
      if (!dead)
        await enqueue(store, { ...spec, id }).then(
          () => mine.add(id),
          () => undefined,
        );
      await worker.idle();
    });
  }
  for (let i = 0; i < 3; i += 1) {
    sched.spawn(`tick#${i}`, async () => {
      ports.time.advance(400);
      await worker.idle();
      await store.settled().catch(() => undefined);
    });
  }
  await sched.runAll();
  dead = true; // crash now if the sequence ended before the chosen statement
  worker.stop();
  await worker.idle();
  const atCrash = rowsOf(store, mine);
  store.close();
  const crashedOnce = atCrash.filter((row) => row.class === "once" && row.status === "in_flight").map((row) => row.id);
  const pendingAtCrash = atCrash.filter((row) => row.status === "pending").map((row) => row.id);

  dead = false;
  ports.time.jumpWall(5_000);
  const restarted = Store.open({ path, registry: fixtureFor().registry, ports, hooks: { volatileForTests: true } });
  await runRecovery(restarted);
  const after = new OutboxWorker(restarted, { id: "w2" });
  after.start();
  await quiesce(restarted, after, mine, (ms) => ports.time.advance(ms));
  const own = (): OutboxRow[] => rowsOf(restarted, mine);
  for (const row of own().filter((candidate) => candidate.status === "unknown")) {
    const roll = random.next();
    if (roll < 0.3)
      await restarted.resolveEffect(ports.ids.id("cmd"), "owner", row.id, roll < 0.15 ? "done" : "failed");
    else if (roll < 0.5 && row.type === FX.once)
      await restarted.presentFact(ports.ids.id("cmd"), "code:lanes", row.id, { ackFor: row.id });
  }
  after.stop();
  const rows = own();
  const lastDecider = (id: string) =>
    restarted.auditTrail("outbox", id).findLast((entry) => entry.to === "done" || entry.to === "failed")?.decider;
  const runsOf = (id: string) => executions.filter((executed) => executed === id).length;
  const report: CrashRun = {
    effects: rows.length,
    executions: executions.length,
    crashedInFlightOnce: crashedOnce.length,
    onceReexecutions: rows.filter((row) => row.class === "once" && runsOf(row.id) > 1).length,
    lostPending:
      rows.filter((row) => !TERMINAL.has(row.status)).length +
      pendingAtCrash.filter((id) => rows.find((row) => row.id === id)?.status === "done" && runsOf(id) === 0).length,
    unresolvedCrashedOnce: crashedOnce.filter((id) => {
      if (rows.find((row) => row.id === id)?.status === "unknown") return false;
      const decider = lastDecider(id);
      return !(decider === "owner" || decider === `resolver:${FX.once}`);
    }).length,
  };
  restarted.close();
  return report;
}

/**
 * Run the seeds in batches sharing one file each; a side connection stays open on the batch file so
 * closing a store is never the file's last close (which costs a checkpoint and a file-lock round trip).
 */
export async function crashModel(seeds: readonly number[], batch = 10): Promise<CrashModelReport> {
  const total = {
    runs: 0,
    effects: 0,
    executions: 0,
    crashedInFlightOnce: 0,
    onceReexecutions: 0,
    lostPending: 0,
    unresolvedCrashedOnce: 0,
  };
  for (let start = 0; start < seeds.length; start += batch) {
    const path = tempDb();
    Store.open({
      path,
      registry: fixtureRegistry().registry,
      ports: fakePorts(),
      hooks: { volatileForTests: true },
    }).close();
    const keeper = new Database(path, { create: false });
    keeper.query("SELECT 1").get();
    try {
      for (const seed of seeds.slice(start, start + batch)) {
        const run = await runCrashSeed(seed, path);
        total.runs += 1;
        total.effects += run.effects;
        total.executions += run.executions;
        total.crashedInFlightOnce += run.crashedInFlightOnce;
        total.onceReexecutions += run.onceReexecutions;
        total.lostPending += run.lostPending;
        total.unresolvedCrashedOnce += run.unresolvedCrashedOnce;
      }
    } finally {
      keeper.close();
    }
  }
  return total;
}
