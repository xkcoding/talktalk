import { writeSync } from "node:fs";

import type { EffectContext, SessionIdentity } from "../adapters/contract.ts";
import { AT, tid } from "../authz/testing/builders.ts";
import { fakePorts, seededRandom } from "../kernel/fakes.ts";
import { forEachSeed, seeds } from "../kernel/interleave.ts";
import { applyLaneRecord } from "../lanes/endpoint/apply.ts";
import type { JournalRecord } from "../lanes/journal/record.ts";
import { Redactor } from "../secrets/redaction.ts";
import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import { OutboxWorker } from "../store/worker.ts";
import { registerStop } from "./cancel.ts";
import { fixture, releaseCampaignStore, testRegistry } from "./fixture.ts";
import { journalSink } from "./inbound.ts";
import { registerHost } from "./lane-start.ts";
import { registerRecovery } from "./recovery.ts";
import { restartSession } from "./restart-session.ts";
import { current, decodeTask } from "./rows.ts";
import { registerSessionStart, sessionReady } from "./session-start.ts";
import { registerUnknown } from "./unknown.ts";
import { sampleCandidate } from "./verification-fixture.ts";
import { handoff, registerVerification, verificationResult } from "./verification-port.ts";
import { registerFence, registerWorktree } from "./worktree.ts";

type Packet = { path: string; origin: SessionIdentity; journal: JournalRecord[]; cut: number; from: number };

async function replay(store: Store, packet: Packet, start: number, end: number) {
  const { origin, journal } = packet;
  const sink = journalSink((laneId, text, journalOffset) => {
    const base = {
      origin,
      observedAt: AT,
      turnId: "t",
      source: { kind: "journal" as const, laneId, connEpoch: 1, journalOffset },
    };
    if (journalOffset === 1) return undefined;
    if (journalOffset === 2) return { ...base, type: "turn.started" };
    if (journalOffset === journal.length - 1) return { ...base, type: "turn.completed", status: "completed" };
    return { ...base, type: "message.completed", messageId: "m" + journalOffset, text };
  });
  for (const record of journal.slice(start, end)) {
    const result = await applyLaneRecord(store, origin.laneId, record, sink);
    if (result.kind !== "applied" && result.kind !== "duplicate") throw new Error("Journal refused");
  }
}

async function drain(store: Store) {
  const worker = new OutboxWorker(store, { id: "campaign" });
  try {
    worker.start();
    await worker.idle();
    if (worker.failures.length) throw new Error("Executor failed");
  } finally {
    worker.stop();
  }
}

async function crash(seed: number) {
  const random = seededRandom(seed);
  const { store, registry, start, path } = await fixture({}, registerFence);
  // Exercise the real outbox chain with doubles at the Git and host process boundaries.
  registerWorktree(registry, async () => ({ kind: "completed" }));
  registerHost(
    registry,
    { start: async () => ({ kind: "completed", value: { connEpoch: 1 } }), alive: async () => undefined },
    sessionReady,
  );
  const deliver = async (origin: SessionIdentity, line: string, ctx: EffectContext) => {
    const length = 4 + Math.floor(random.next() * 5);
    const journal = Array.from({ length }, (_, offset): JournalRecord => {
      const common = { offset, at: { wallMs: offset, monoMs: offset }, connEpoch: 1 };
      return offset === 0
        ? { ...common, dir: "out", line, claimEpoch: ctx.claimEpoch, outboxId: ctx.outboxId }
        : { ...common, dir: "in", line: offset === 1 ? '{"id":1,"result":{}}' : "event-" + offset };
    });
    const cut = Math.floor(random.next() * (length + 1));
    const packet = { path, origin, journal, cut, from: Math.floor(random.next() * (cut + 1)) };
    await replay(store, packet, 0, cut);
    // The parent retains the fake lane journal. Kill this writer inside agent.start,
    // before the executor can return its result or close SQLite.
    writeSync(1, JSON.stringify(packet));
    process.kill(process.pid, "SIGKILL");
  };
  registerSessionStart(
    registry,
    {
      redactor: new Redactor(),
      live: new Map(),
      start: async (origin) => ({ ok: true, value: restartSession(origin, (line, ctx) => deliver(origin, line, ctx)) }),
    },
    registerUnknown(registry),
  );
  if (!(await start()).ok) throw new Error("dispatch failed");
  await drain(store);
  throw new Error("Store owner survived send");
}

if (import.meta.main) await crash(Number(process.argv[2]));

async function killWriter(seed: number): Promise<Packet> {
  const child = Bun.spawn([process.execPath, import.meta.path, String(seed)], { stdout: "pipe", stderr: "pipe" });
  const [output, errors] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (child.signalCode !== "SIGKILL") throw new Error("Writer did not die by SIGKILL: " + errors);
  return JSON.parse(output);
}

export async function durability() {
  const counts = { kills: 0, attached: 0, repeated: 0, skipped: 0, duplicates: 0, stopped: 0 };
  const runs = await forEachSeed(seeds(1000), async (seed) => {
    const packet = await killWriter(seed);
    counts.kills++;
    const { origin, journal, path } = packet;
    const { laneId, taskId, attemptId } = origin;
    const registry = testRegistry(),
      ports = fakePorts(10000 + seed);
    registerFence(registry);
    const store = Store.open({ path, ports, registry });
    const command = (name: string) => ({
      name,
      actor: "module:verification",
      args: {},
      commandId: ports.ids.id("cmd"),
    });
    const redactor = new Redactor();
    let live = true,
      attached = 0,
      verified = 0;
    const session = restartSession(origin, async () => {
      counts.repeated++;
    });
    const sessions = { live: new Map(), redactor, start: async () => ({ ok: true as const, value: session }) };
    registerSessionStart(registry, sessions, registerUnknown(registry));
    registerStop(registry, async () => {
      live = false;
      counts.stopped++;
    });
    registerVerification(registry, async (_type, message) => {
      verified++;
      const result = await store.commit(
        command("verification.result"),
        verificationResult(
          taskId,
          attemptId,
          { candidate: message.candidate, outcome: "pass", evidenceRef: tid("evidence", 1) },
          redactor,
        ),
      );
      if (!result.ok) throw new Error("Report refused");
    });
    const watch = registerRecovery(store, {
      restore: () => true,
      probe: async (id) => ({
        state: "live",
        status: {
          type: "lane.status",
          laneId: id,
          connEpoch: 1,
          agentPid: 2,
          agentRunning: live && id === laneId,
          journalHead: journal.length - 1,
          nonce: 0,
          journalAvailable: true,
        },
      }),
      replay: async (_, head) => replay(store, packet, packet.from, head + 1),
      attach: async (task) => {
        if (task.a.attemptId !== attemptId) throw new Error("Wrong live attempt");
        sessions.live.set(attemptId, session);
        attached++;
      },
    });
    try {
      const before = store.outbox.rows().filter((r) => r.type === "agent.start");
      if (before.length !== 1 || before[0]?.status !== "in_flight") throw new Error("Missing durable in-flight send");
      await runRecovery(store);
      const hooks = await watch();
      try {
        await drain(store);
        const task = decodeTask(store.snapshot(["tasks"]).rows[0]);
        if (!live || attached !== 1 || task?.a.state !== "running" || task.row.fields["sessionEnded"])
          throw new Error("Live lane not recovered");
        counts.attached++;
        if (store.outbox.row(before[0].id)?.status !== "done") throw new Error("Start unresolved");
        const applied = store.auditTrail("dispatch.offset", laneId).length;
        counts.skipped += Math.max(0, journal.length - applied);
        counts.duplicates += Math.max(0, applied - journal.length);
        const stable = await store.commit(command("stable"), (ctx) => {
          const t = current(ctx, taskId);
          if (!t) throw new Error("Missing task");
          return { result: {}, ...handoff(t, sampleCandidate) };
        });
        await drain(store);
        if (
          !stable.ok ||
          verified !== 1 ||
          hooks.errors().length ||
          store.snapshot(["tasks"]).rows[0]?.state !== "awaiting_review"
        )
          throw new Error("Missing verified candidate");
      } finally {
        hooks.close();
      }
    } finally {
      releaseCampaignStore(store);
    }
  });
  return { runs, ...counts };
}
