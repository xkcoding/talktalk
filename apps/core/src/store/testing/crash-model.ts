// Seeded crash model (spec "Crash matrix", seeded random crash runs). Per seed, a seeded interleaving
// of steps runs against two workers (short leases) without waiting for them to go idle in between:
// commands enqueue effects of every class (several on one serial key), workers are woken, a stalled
// claimer claims a row and comes back after its lease may have lapsed, executors succeed, fail, turn
// ambiguous or hang past their deadline, and the clock ticks. The process "dies" at a random
// statement (that transaction rolls back; nothing in the process writes or executes afterwards). The
// store is reopened, recovered and drained; some unknown rows are then resolved by the owner or a
// fact. Counted: `once` re-executions, lost effects (pending or claimed at the crash and never run
// after it), crashed `once` rows that end neither `unknown` nor resolved by the owner or a fact,
// serial-key overlaps, plus how often deadlines and lease fencing were reached. Real process crashes
// on a real file are the crash matrix's job; this model explores many orderings cheaply.
import { Database } from "bun:sqlite";

import type { EffectId } from "@talktalk/protocol";

import { fakePorts, seededRandom } from "../../kernel/fakes.ts";
import { Interleaver } from "../../kernel/interleave.ts";
import { runRecovery } from "../recovery.ts";
import type { EffectView, ExecutorResult, ProbeOutcome } from "../registry.ts";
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
  readonly serialOverlaps: number;
  readonly deadlines: number;
  readonly fencedStaleClaims: number;
  /** A stalled claimer's in_flight mark accepted under an epoch that was no longer current. */
  readonly staleInFlight: number;
}

export interface CrashModelReport extends CrashRun {
  readonly runs: number;
}

const RUN_KEYS = [
  "effects",
  "executions",
  "crashedInFlightOnce",
  "onceReexecutions",
  "lostPending",
  "unresolvedCrashedOnce",
  "serialOverlaps",
  "deadlines",
  "fencedStaleClaims",
  "staleInFlight",
] as const satisfies readonly (keyof CrashRun)[];

const TERMINAL = new Set(["done", "failed", "unknown", "superseded"]);
const TYPES = [FX.once, FX.idempotent, FX.probeable];
const LEASE_MS = 500;
const HANG_MS = 1_500; // longer than the fixture's 1 s executor deadline

const rowsOf = (store: Store, ids: ReadonlySet<string>): OutboxRow[] =>
  [...ids].flatMap((id) => store.outbox.row(id) ?? []);

async function quiesce(
  store: Store,
  workers: readonly OutboxWorker[],
  mine: ReadonlySet<string>,
  advance: (ms: number) => void,
) {
  for (let round = 0; round < 16; round += 1) {
    for (const worker of workers) worker.wake();
    for (const worker of workers) await worker.idle();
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
  const executions: { id: string; afterCrash: boolean }[] = [];
  const mine = new Set<EffectId>();
  const state = { dead: false, restarted: false, store: undefined as Store | undefined };
  let statements = 0;
  let serialOverlaps = 0;
  let fencedStaleClaims = 0;
  let staleInFlight = 0;
  let stalledRow: string | undefined;
  const crashAt = 1 + Math.floor(random.next() * 60);

  const outcome = async (view: EffectView): Promise<ExecutorResult> => {
    const row = state.store?.outbox.row(view.id);
    const overlapping = state.store?.outbox
      .inFlight()
      .filter((other) => other.id !== view.id && other.serialKey !== null && other.serialKey === row?.serialKey);
    serialOverlaps += overlapping?.length ?? 0;
    const roll = random.next();
    if (roll < 0.1 && !state.restarted) {
      await new Promise<void>((resolve) => ports.scheduler.after(HANG_MS, resolve));
      return { kind: "completed" };
    }
    return roll < 0.6 ? { kind: "completed" } : roll < 0.75 ? { kind: "failed" } : { kind: "ambiguous" };
  };
  const fixtureFor = () => {
    const fixture = fixtureRegistry();
    fixture.controls.outcome = outcome;
    fixture.controls.probe = (): ProbeOutcome =>
      pick<ProbeOutcome>([{ kind: "confirmed" }, { kind: "not_confirmed" }, { kind: "probe_error" }]) ?? {
        kind: "confirmed",
      };
    // An executor invoked after the crash, before the restart, never ran: the process is gone.
    fixture.controls.onExecute = (execution) => {
      if (!state.dead) executions.push({ id: execution.id, afterCrash: state.restarted });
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
        if (state.dead || statements === crashAt) {
          state.dead = true;
          throw new InjectedCrash("process died");
        }
      },
    },
  });
  state.store = store;
  await runRecovery(store).catch(() => undefined);
  const workers = [
    new OutboxWorker(store, { id: "w1", leaseMs: LEASE_MS }),
    new OutboxWorker(store, { id: "w2", leaseMs: LEASE_MS }),
  ];
  const sched = new Interleaver(seed);
  const commands = 3 + Math.floor(random.next() * 4);
  for (let i = 0; i < commands; i += 1) {
    const key = pick([undefined, `attempt:A:${seed}`, `attempt:A:${seed}`, `attempt:B:${seed}`]);
    const spec = effect(pick(TYPES) ?? FX.once, `s${seed}e${i}`, key === undefined ? {} : { serialKey: key });
    const id: EffectId = ports.ids.id("effect");
    sched.spawn(`enqueue#${i}`, async () => {
      if (state.dead) return;
      await enqueue(store, { ...spec, id }).then(
        () => mine.add(id),
        () => undefined,
      );
    });
  }
  for (const [i, worker] of workers.entries()) sched.spawn(`start#${i}`, () => worker.start());
  // A claimer that stalls after its claim and comes back later, maybe after its lease lapsed.
  // It executes but never reports (it dies before its result), so its row is left to recovery.
  for (let i = 0; i < 2; i += 1) {
    sched.spawn(`stall#${i}.claim`, async () => {
      if (state.dead) return;
      // The second claimer first expires lapsed leases, so it may take over the first one's row.
      if (i === 1) await store.outbox.expireLeases().catch(() => undefined);
      const claimable = store.outbox.claimable();
      const row = claimable.find((candidate) => candidate.id === stalledRow) ?? claimable[0];
      if (row === undefined) return;
      stalledRow ??= row.id;
      const epoch = await store.outbox.claim(row.id, "stalled", LEASE_MS);
      if (epoch === undefined) return;
      sched.spawn(`stall#${i}.resume`, async () => {
        const current = store.outbox.row(row.id)?.claimEpoch;
        const gate = await store.outbox.markInFlight(row.id, epoch, "stalled");
        if (!gate.ok && gate.reason === "stale") fencedStaleClaims += 1;
        if (gate.ok && current !== epoch) staleInFlight += 1;
        const executor = fixtureFor().registry.executor(row.type);
        if (gate.ok && executor !== undefined) {
          void executor({ ...gate.row, claimEpoch: epoch, attempt: gate.row.attempts }).catch(() => undefined);
        }
      });
    });
  }
  for (let i = 0; i < 4; i += 1) {
    sched.spawn(`tick#${i}`, () => ports.time.advance(200 + Math.floor(random.next() * 1_300)));
  }
  await sched.runAll();
  // No idle() here: an executor may hang on the clock, and the process dies with work in flight.
  state.dead = true; // crash now if the sequence ended before the chosen statement
  for (const worker of workers) worker.stop();
  const atCrash = rowsOf(store, mine);
  store.close();
  const crashedOnce = atCrash.filter((row) => row.class === "once" && row.status === "in_flight").map((row) => row.id);
  const waitingAtCrash = atCrash
    .filter((row) => row.status === "pending" || row.status === "claimed")
    .map((row) => row.id);

  state.dead = false;
  state.restarted = true;
  ports.time.jumpWall(5_000);
  const restarted = Store.open({ path, registry: fixtureFor().registry, ports, hooks: { volatileForTests: true } });
  state.store = restarted;
  await runRecovery(restarted);
  const after = [new OutboxWorker(restarted, { id: "w3" }), new OutboxWorker(restarted, { id: "w4" })];
  for (const worker of after) worker.start();
  await quiesce(restarted, after, mine, (ms) => ports.time.advance(ms));
  for (const row of rowsOf(restarted, mine).filter((candidate) => candidate.status === "unknown")) {
    const roll = random.next();
    if (roll < 0.3)
      await restarted.resolveEffect(ports.ids.id("cmd"), "owner", row.id, roll < 0.15 ? "done" : "failed");
    else if (roll < 0.5 && row.type === FX.once)
      await restarted.presentFact(ports.ids.id("cmd"), "code:lanes", row.id, { ackFor: row.id });
  }
  for (const worker of after) worker.stop();
  const rows = rowsOf(restarted, mine);
  const lastDecider = (id: string) =>
    restarted.auditTrail("outbox", id).findLast((entry) => entry.to === "done" || entry.to === "failed")?.decider;
  const runsOf = (id: string, afterCrash?: boolean) =>
    executions.filter((run) => run.id === id && (afterCrash === undefined || run.afterCrash === afterCrash)).length;
  const report: CrashRun = {
    effects: rows.length,
    executions: executions.length,
    crashedInFlightOnce: crashedOnce.length,
    onceReexecutions: rows.filter((row) => row.class === "once" && runsOf(row.id) > 1).length,
    lostPending:
      rows.filter((row) => !TERMINAL.has(row.status)).length +
      waitingAtCrash.filter((id) => runsOf(id, true) === 0).length,
    unresolvedCrashedOnce: crashedOnce.filter((id) => {
      if (rows.find((row) => row.id === id)?.status === "unknown") return false;
      const decider = lastDecider(id);
      return !(decider === "owner" || decider === `resolver:${FX.once}`);
    }).length,
    serialOverlaps,
    deadlines: rows.filter((row) => restarted.auditTrail("outbox", row.id).some((entry) => entry.reason === "deadline"))
      .length,
    fencedStaleClaims,
    staleInFlight,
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
    serialOverlaps: 0,
    deadlines: 0,
    fencedStaleClaims: 0,
    staleInFlight: 0,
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
        for (const key of RUN_KEYS) total[key] += run[key];
      }
    } finally {
      keeper.close();
    }
  }
  return total;
}
