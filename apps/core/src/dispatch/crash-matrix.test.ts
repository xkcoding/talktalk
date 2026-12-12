import { test, expect } from "bun:test";
import { rmSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { FRAME_LIMITS, encodeRequestKey } from "@talktalk/protocol";

import type { EffectContext } from "../adapters/contract.ts";
import { applyLaneRecord } from "../lanes/endpoint/apply.ts";
import { LaneEndpoint } from "../lanes/endpoint/endpoint.ts";
import { Liveness } from "../lanes/endpoint/liveness.ts";
import { frameHandlers } from "../lanes/frames.ts";
import { decodeRecord } from "../lanes/journal/record.ts";
import { journalPath } from "../lanes/records.ts";
import { startLane } from "../lanes/start.ts";
import { spawnCoreChild } from "../lanes/testing/core-child.ts";
import { fakeLaneStart, nextEvent, shortRoot } from "../lanes/testing/core.ts";
import { entitlementFixture } from "../secrets/entitlement-fixture.ts";
import { Redactor } from "../secrets/redaction.ts";
import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import type { Writes } from "../store/types.ts";
import { OutboxWorker } from "../store/worker.ts";
import { registerStop, cancel } from "./cancel.ts";
import { fixture, testRegistry } from "./fixture.ts";
import { git } from "./git.ts";
import { journalSink } from "./inbound.ts";
import { hostSettings } from "./lane-fixture.ts";
import { LaneStarts, registerHost } from "./lane-start.ts";
import { enqueueAgentSend, registerOutbound } from "./outbound.ts";
import { trigger } from "./quiescence.ts";
import { registerRecovery, waitForReplay, lossHandler, observeExits } from "./recovery.ts";
import { closeRequest } from "./requests.ts";
import { current, decodeTask, update, type Current } from "./rows.ts";
import { sessionReady, registerSessionStart } from "./session-start.ts";
import { repository } from "./testing.ts";
import { registerUnknown } from "./unknown.ts";
import { registerVerification } from "./verification-port.ts";
import { registerFence, registerWorktree } from "./worktree.ts";
const noop = () => {};
async function flight(store: Store, type: string) {
  const row = store.outbox.claimable().find((r) => r.type === type);
  if (!row) throw new Error("missing " + type);
  const epoch = (await store.outbox.claim(row.id, "w", 1000)) ?? 0;
  expect((await store.outbox.markInFlight(row.id, epoch, "w")).ok).toBe(true);
  return { outboxId: row.id, claimEpoch: epoch };
}

test.each(["death", "complete"])(
  "INV-DISPATCH-007 restart matrix %s",
  async (mode) => {
    const root = shortRoot(),
      controlDir = join(root, "ctl"),
      socket = join(controlDir, "run/lanes.sock");
    const { repo, baseSha } = repository();
    git(repo, ["remote", "add", "origin", repo]);
    const f = await fixture({}, registerWorktree);
    const { ports, path, command } = f;
    await f.start(repo, baseSha);
    const task = decodeTask(f.store.snapshot(["tasks"]).rows[0]);
    if (!task) throw new Error("missing");
    const { a } = task,
      { laneId, taskId } = a;
    const { keychain, backend } = entitlementFixture();
    const verified: string[] = [];
    let store = f.store,
      shutdown = noop,
      pid: number | undefined;
    const cleanup = () => {
      shutdown();
      store.close();
    };
    const reopen = () => {
      cleanup();
      const registry = testRegistry();
      registerFence(registry);
      registerWorktree(registry);
      store = Store.open({ registry, path, ports });
      shutdown = noop;
      return registry;
    };
    const commit = async (fn: (t: Current) => Writes) => {
      const r = await store.commit(command("fixture"), (ctx) => {
        const t = current(ctx, taskId);
        if (!t) throw new Error("missing");
        return { result: {}, ...fn(t) };
      });
      if (!r.ok) throw new Error(r.error.message);
    };
    const drain = async (until?: string) => {
      const worker = new OutboxWorker(store, { id: "worker" });
      const off = store.onCommitted(() => {
        if (until && store.outbox.rows().some((r) => r.type === until && r.status === "pending")) worker.stop();
      });
      await worker.drain();
      await worker.idle();
      off();
      worker.stop();
      expect(worker.failures).toEqual([]);
    };
    const read = () => store.snapshot(["tasks"]).rows[0];
    const restart = async () => {
      const registry = reopen();
      const endpoint = new LaneEndpoint({ store, controlDir, ports, sink: journalSink(() => undefined) });
      const live = new Liveness(endpoint, {
        store,
        controlDir,
        scheduler: ports.scheduler,
        onLost: lossHandler(store),
        alive: () => pid !== undefined,
      });
      const exits = observeExits(store, endpoint);
      const connected = nextEvent(endpoint, (e) => e.kind === "connected");
      Bun.spawnSync(["/bin/rm", "-f", socket], { env: { PATH: "/bin" } });
      const listener = Bun.listen({
        unix: socket,
        socket: frameHandlers(FRAME_LIMITS.lane, (frames) => endpoint.accept(frames)),
      });
      const redactor = new Redactor();
      const starts = new LaneStarts({
        store,
        endpoint,
        keychain,
        redactor,
        settings: hostSettings(root, []),
        notify: () => {},
      });
      registerHost(registry, starts, sessionReady);
      const unknown = registerUnknown(registry);
      const sessions = {
        live: new Map(),
        redactor,
        start: async (): Promise<never> => {
          throw new Error("unexpected start");
        },
      };
      sessions.live.set(a.attemptId, {
        interrupt: async ({ outboxId, claimEpoch }: EffectContext) => ({
          ok: (
            await endpoint.write(laneId, {
              outboxId,
              claimEpoch,
              line: JSON.stringify({ id: 2, method: "turn/interrupt" }),
            })
          ).written,
        }),
      });
      registerSessionStart(registry, sessions, unknown);
      registerOutbound(registry, sessions, endpoint, { unknown, result: () => ({}) });
      registerStop(registry, async (lane) => {
        const closed = nextEvent(endpoint, (e) => e.kind === "closed");
        if (endpoint.send(lane, { type: "lane.stop", reason: "task_ended" })) await closed;
      });
      registerVerification(
        registry,
        async (_type, msg) => {
          verified.push(msg.candidate.candidateSha);
        },
        50,
      );
      const follow = registerRecovery(store, {
        probe: live.probe.bind(live),
        restore: (t) => starts.restore(t),
        attach: async () => {},
        replay: (lane, head) => waitForReplay(store, endpoint, lane, head),
      });
      const hello = await connected;
      if (hello.kind !== "connected") throw new Error("missing host");
      expect(hello.hello.hostPid).toBe(pid ?? 0);
      await runRecovery(store);
      const hooks = await follow();
      shutdown = () => {
        hooks.close();
        exits.close();
        listener.stop(true);
        starts.release(laneId);
      };
      return { live, endpoint, hooks };
    };
    const child = spawnCoreChild(root);
    let killed = false;
    try {
      await child.next((e) => e.kind === "listening");
      const setup = reopen();
      setup.registerEffect({
        type: "dispatch.host",
        class: "probeable",
        deadlineMs: 30000,
        probe: { maxErrors: 1, run: async () => ({ kind: "not_confirmed" }) },
      });
      await runRecovery(store);
      await drain();
      expect(store.outbox.rows().filter((r) => r.type === "dispatch.worktree")).toMatchObject([
        { status: "done", attempts: 1 },
      ]);
      console.info("dispatch commit → one worktree");
      await flight(store, "dispatch.host");
      const script =
        'for await(const line of console){const r=JSON.parse(line);console.log(JSON.stringify({id:r.id,result:{turn:"t"}}))}';
      const started = await startLane(
        fakeLaneStart(root, laneId, [], {
          taskId,
          attemptId: a.attemptId,
          agent: { argv: [process.execPath, "-e", script], env: {}, cwd: task.place.worktreePath },
        }),
      );
      pid = started.hostPid;
      await child.next((e) => e.kind === "applied" && e.offset === 0);
      const firstRecord = decodeRecord(readFileSync(journalPath(controlDir, laneId), "utf8").split("\n")[0] ?? "");
      if (!firstRecord) throw new Error("No process start record");
      await applyLaneRecord(
        store,
        laneId,
        firstRecord,
        journalSink(() => undefined),
      );
      process.kill(child.pid, "SIGKILL");
      await child.exited;
      killed = true;
      const first = await restart();
      await drain("agent.start");
      await commit(() => ({}));

      expect(first.hooks.errors()).toEqual([]);
      expect(store.outbox.rows().filter((r) => r.type === "agent.start")).toHaveLength(1);
      console.info("host spawned → SIGKILL core → same host, one start");
      const context = await flight(store, "agent.start");
      const reply = nextEvent(first.endpoint, (e) => e.kind === "applied" && e.record.dir === "in");
      expect(
        await first.endpoint.write(laneId, { ...context, line: JSON.stringify({ id: 1, method: "turn/start" }) }),
      ).toEqual({ written: true });
      await reply;
      console.info("acknowledged first turn");
      const second = await restart();
      expect(store.outbox.row(context.outboxId)?.status).toBe("done");
      const lines = readFileSync(journalPath(controlDir, laneId), "utf8").split("\n").map(decodeRecord);
      expect(lines.filter((r) => r?.dir === "out" && r.outboxId === context.outboxId)).toHaveLength(1);
      console.info("first turn in flight → confirmed once");
      if (mode === "death") {
        const lost = Promise.withResolvers<void>();
        second.live.onLost(() => lost.resolve());
        const dead = pid;
        pid = undefined;
        process.kill(dead, "SIGKILL");
        await lost.promise;
        expect(read()).toMatchObject({ state: "outcome_unknown", reason: "lane_host_lost" });
        console.info("SIGKILL host → immediate lane_host_lost");
        return;
      }
      const key = encodeRequestKey(laneId, 1, 10);
      await commit((t) => ({
        ...update(t, t.a, "fixture", { requests: [{ key, kind: "approval", owner: true }] }),
        effects: [
          enqueueAgentSend(t, "answer", { key, answer: { kind: "decision", decision: "accept", requestKey: key } }),
        ],
      }));
      await commit((t) => closeRequest(t, key));
      await drain();
      expect(store.outbox.rows().find((r) => r.type === "agent.answer")?.status).toBe("superseded");
      console.info("answer vs clear → superseded");
      await commit((t) => ({
        ...update(t, t.a, "fixture", { turnComplete: true, turnPending: false, turnId: "t" }),
        ...trigger(t, "t"),
      }));
      const sample = async () => {
        ports.time.advance(50);
        await store.settled();
        await drain("verification.requested");
      };
      await sample();
      expect(read()?.fields["sample"]).toBeDefined();
      await restart();
      await sample();
      expect(store.outbox.rows().filter((r) => r.type === "dispatch.candidate")).toHaveLength(0);
      console.info("sampling restart → discarded old sample");
      await sample();
      const candidate = read()?.fields["candidate"];
      expect(candidate).toBeDefined();
      expect(verified).toEqual([]);
      await restart();
      await drain();
      expect(verified).toHaveLength(1);
      expect(candidate).toMatchObject({ candidateSha: verified[0] });
      console.info("candidate restart → same SHA handed off once");
      expect((await store.commit(command("task.cancel"), cancel(taskId))).ok).toBe(true);
      const { endpoint: endpointForCancel } = await restart();
      await drain();
      await drain();
      expect(store.outbox.rows().find((r) => r.type === "agent.interrupt")?.status).toBe("done");
      expect(endpointForCancel.connected(laneId)).toBe(false);
      pid = undefined;
      expect(read()?.state).toBe("cancelled");
      console.info("cancel restart → interrupt after supersession");
    } finally {
      if (!killed) process.kill(child.pid, "SIGKILL");
      if (pid)
        try {
          process.kill(pid, "SIGTERM");
        } catch {}
      cleanup();
      backend.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);
