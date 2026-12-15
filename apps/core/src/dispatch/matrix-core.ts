// The child owns both the writer lock and the C7 endpoint. No graceful close at a crash point.
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { FRAME_LIMITS, encodeRequestKey, type LaneId } from "@talktalk/protocol";

import { fakePorts } from "../kernel/fakes.ts";
import { systemPorts } from "../kernel/ports.ts";
import { LaneEndpoint } from "../lanes/endpoint/endpoint.ts";
import { Liveness } from "../lanes/endpoint/liveness.ts";
import { frameHandlers } from "../lanes/frames.ts";
import { decodeRecord } from "../lanes/journal/record.ts";
import { journalPath, readLaneRecord, hostAlive } from "../lanes/records.ts";
import { nextEvent } from "../lanes/testing/core.ts";
import { entitlementFixture } from "../secrets/entitlement-fixture.ts";
import { Redactor } from "../secrets/redaction.ts";
import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import type { Writes } from "../store/types.ts";
import { OutboxWorker } from "../store/worker.ts";
import { cancel, registerStop } from "./cancel.ts";
import { fixture, testRegistry } from "./fixture.ts";
import { git } from "./git.ts";
import { journalSink } from "./inbound.ts";
import { hostSettings } from "./lane-fixture.ts";
import { LaneStarts, registerHost } from "./lane-start.ts";
import { enqueueAgentSend, registerOutbound } from "./outbound.ts";
import { trigger } from "./quiescence.ts";
import { registerRecovery, waitForReplay, lossHandler, observeExits } from "./recovery.ts";
import { closeRequest } from "./requests.ts";
import { restartSession } from "./restart-session.ts";
import { current, decodeTask, update, type Current } from "./rows.ts";
import { sessionReady, registerSessionStart, type Sessions } from "./session-start.ts";
import { repository } from "./testing.ts";
import { registerUnknown } from "./unknown.ts";
import { registerVerification, candidateOf } from "./verification-port.ts";
import { registerFence, registerWorktree } from "./worktree.ts";

export const MATRIX_CORE = import.meta.path;
const stages = ["dispatch", "host", "turn", "sample", "candidate", "cancel", "finish", "death"];
const script =
  'for await(const line of console){const r=JSON.parse(line);console.log(JSON.stringify({id:r.id,result:{turn:"t"}}))}';
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function crash(): never {
  process.kill(process.pid, "SIGKILL");
  throw new Error("SIGKILL failed");
}

async function main(root: string, stage: string) {
  const meta = join(root, "case.json"),
    controlDir = join(root, "ctl"),
    socket = join(controlDir, "run/lanes.sock");
  check(stages.includes(stage), "Unknown stage");
  if (stage === "dispatch") {
    const { repo, baseSha } = await repository();
    await git(repo, ["remote", "add", "origin", repo]);
    const f = await fixture({}, registerWorktree);
    check((await f.start(repo, baseSha)).ok, "dispatch refused");
    const laneId = decodeTask(f.store.snapshot(["tasks"]).rows[0])?.a.laneId;
    check(laneId && f.store.outbox.claimable()[0]?.type === "dispatch.worktree", "missing pending worktree");
    writeFileSync(meta, JSON.stringify({ path: f.path, laneId }));
    crash();
  }
  const { path, laneId }: { path: string; laneId: LaneId } = JSON.parse(readFileSync(meta, "utf8"));
  const registry = testRegistry(),
    ports = fakePorts(600 + stages.indexOf(stage));
  registerFence(registry);
  registerWorktree(registry);
  const store = Store.open({ registry, path, ports });
  const read = () => store.snapshot(["tasks"]).rows[0];
  const task = decodeTask(read());
  check(task && task.a.laneId === laneId, "wrong DB");
  const { taskId, attemptId } = task.a;
  const command = (name: string) => ({ commandId: ports.ids.id("cmd"), name, actor: "owner", args: {} });
  const commit = async (fn: (t: Current) => Writes) => {
    const result = await store.commit(command("fixture"), (ctx) => {
      const t = current(ctx, taskId);
      check(t, "missing attempt");
      return { result: {}, ...fn(t) };
    });
    check(result.ok, "command refused");
  };
  const rows = (type: string) => store.outbox.rows().filter((r) => r.type === type);
  const drain = async (until?: string) => {
    const worker = new OutboxWorker(store, { id: "matrix" });
    const off = store.onCommitted(() => {
      if (until && rows(until).some((r) => r.status === "pending")) worker.stop();
    });
    try {
      await worker.drain();
      await worker.idle();
      check(!worker.failures.length, "worker failure");
    } finally {
      off();
      worker.stop();
    }
  };
  mkdirSync(join(controlDir, "run"), { recursive: true, mode: 0o700 });
  rmSync(socket, { force: true });
  const io = systemPorts();
  const endpoint = new LaneEndpoint({ store, controlDir, ports: io, sink: journalSink(() => undefined) });
  const live = new Liveness(endpoint, { store, controlDir, scheduler: io.scheduler, onLost: lossHandler(store) });
  const exits = observeExits(store, endpoint, undefined, live);
  const hello = nextEvent(endpoint, (e) => e.kind === "connected");
  const listener = Bun.listen({
    unix: socket,
    socket: frameHandlers(FRAME_LIMITS.lane, (frames) => endpoint.accept(frames)),
  });
  const { keychain, backend } = entitlementFixture();
  const redactor = new Redactor();
  const starts = new LaneStarts({
    store,
    endpoint,
    keychain,
    redactor,
    settings: hostSettings(root, [process.execPath, "-e", script]),
    notify: () => {},
  });
  registerHost(
    registry,
    {
      alive: starts.alive.bind(starts),
      start: async (payload) => {
        check(stage === "host", "unexpected respawn");
        const result = await starts.start(payload);
        check(result.kind === "completed", "host launch failed");
        await waitForReplay(store, endpoint, laneId, 0);
        check(store.auditTrail("dispatch.offset", laneId).length === 1, "wrong store owns endpoint");
        check(
          rows("dispatch.worktree")[0]?.attempts === 1 && rows("dispatch.worktree")[0]?.status === "done",
          "worktree count",
        );
        check(rows("dispatch.host")[0]?.status === "in_flight" && rows("agent.start").length === 0, "premature send");
        crash();
      },
    },
    sessionReady,
  );
  const unknown = registerUnknown(registry);
  const deliver: Parameters<typeof restartSession>[1] = async (line, ctx) => {
    const reply = nextEvent(endpoint, (e) => e.kind === "applied" && e.record.dir === "in");
    check(
      (await endpoint.write(laneId, { outboxId: ctx.outboxId, claimEpoch: ctx.claimEpoch, line })).written === true,
      "write failed",
    );
    await reply;
    if (stage === "turn") {
      check(
        rows("agent.start").length === 1 &&
          rows("agent.start")[0]?.status === "in_flight" &&
          read()?.state === "running",
        "first turn not in flight",
      );
      crash();
    }
  };
  const sessions: Sessions = {
    live: new Map(),
    redactor,
    start: async (identity) => {
      check(stage === "turn", "first turn repeated");
      return { ok: true, value: restartSession(identity, deliver) };
    },
  };
  registerSessionStart(registry, sessions, unknown);
  registerOutbound(registry, sessions, endpoint, { unknown, result: () => ({}) });
  registerStop(registry, async (lane) => {
    const closed = nextEvent(endpoint, (e) => e.kind === "closed");
    check(endpoint.send(lane, { type: "lane.stop", reason: "task_ended" }), "host stop failed");
    await closed;
  });
  const verified: string[] = [];
  registerVerification(
    registry,
    async (_type, msg) => {
      verified.push(msg.candidate.candidateSha);
    },
    50,
  );
  const watch = registerRecovery(store, {
    probe: live.probe.bind(live),
    restore: (t) => starts.restore(t),
    replay: (lane, head) => waitForReplay(store, endpoint, lane, head),
    attach: async (t) => {
      sessions.live.set(attemptId, restartSession({ ...t.a, instanceId: t.place.instanceId, connEpoch: 1 }, deliver));
    },
  });
  if (stage !== "host") {
    const event = await hello;
    check(
      event.kind === "connected" && event.hello.hostPid === readLaneRecord(controlDir, laneId)?.hostPid,
      "wrong host",
    );
  }
  await runRecovery(store);
  const hooks = await watch();
  if (stage === "host" || stage === "turn") {
    await drain();
    // Probe continuations perform an asynchronous liveness check after commit.
    if (stage === "turn" && !rows("agent.start").length) {
      const queued = Promise.withResolvers<void>();
      const off = store.onCommitted(() => {
        if (rows("agent.start").length) queued.resolve();
      });
      await queued.promise;
      off();
      await drain();
    }
    throw new Error("Did not reach " + stage + " crash point");
  }
  const sends = () =>
    readFileSync(journalPath(controlDir, laneId), "utf8")
      .split("\n")
      .map(decodeRecord)
      .filter((r) => r?.dir === "out");
  const first = rows("agent.start");
  check(first.length === 1 && first[0]?.status === "done" && first[0].attempts === 1, "first turn unresolved");
  check(sends().filter((r) => r?.dir === "out" && r.outboxId === first[0]?.id).length === 1, "wrong journal count");
  const sample = async (ms: number) => {
    ports.time.advance(ms);
    await store.settled();
    await drain("verification.requested");
  };
  if (stage === "sample") {
    const key = encodeRequestKey(laneId, 1, 10);
    await commit((t) => ({
      ...update(t, t.a, "fixture", { requests: [{ key, kind: "approval", owner: true }] }),
      effects: [
        enqueueAgentSend(t, "answer", { key, answer: { kind: "decision", decision: "accept", requestKey: key } }),
      ],
    }));
    await commit((t) => closeRequest(t, key));
    await drain();
    check(rows("agent.answer")[0]?.status === "superseded" && sends().length === 1, "answer reached agent");
    await commit((t) => ({
      ...update(t, t.a, "fixture", { turnComplete: true, turnPending: false, turnId: "t" }),
      ...trigger(t, "t"),
    }));
    await sample(50);
    check(read()?.fields["sample"], "missing first sample");
    crash();
  }
  if (stage === "candidate") {
    await sample(100);
    check(
      rows("dispatch.candidate").length === 0 && read()?.fields["sampleBoot"] !== task.row.fields["sampleBoot"],
      "stale sample reused",
    );
    await sample(50);
    check(
      read()?.fields["candidate"] && !verified.length && rows("verification.requested")[0]?.status === "pending",
      "candidate not pending",
    );
    crash();
  }
  if (stage === "cancel") {
    let sha: string | undefined;
    await commit((t) => {
      sha = candidateOf(t)?.candidateSha;
      return {};
    });
    await drain();
    check(sha && verified.length === 1 && verified[0] === sha, "wrong candidate");
    check(
      (await store.commit(command("task.cancel"), cancel(taskId))).ok &&
        rows("agent.interrupt")[0]?.status === "pending",
      "missing interrupt",
    );
    crash();
  }
  if (stage === "finish") {
    await drain();
    check(rows("agent.interrupt")[0]?.status === "done" && sends().length === 2, "interrupt missing");
    check(
      read()?.state === "cancelled" && !endpoint.connected(laneId) && rows("agent.answer")[0]?.status === "superseded",
      "cancel not durable",
    );
  } else {
    const record = readLaneRecord(controlDir, laneId);
    check(record?.hostPid && hostAlive(record), "host not live");
    const lost = Promise.withResolvers<void>();
    live.onLost(() => lost.resolve());
    process.kill(record.hostPid, "SIGKILL");
    await lost.promise;
    check(
      !hostAlive(record) && read()?.state === "outcome_unknown" && read()?.reason === "lane_host_lost",
      "host death not classified",
    );
  }
  check(!hooks.errors().length && !exits.failures.length, "async failures");
  hooks.close();
  exits.close();
  listener.stop(true);
  starts.release(laneId);
  backend.dispose();
  store.close();
}

if (import.meta.main) await main(process.argv[2] ?? "", process.argv[3] ?? "");
