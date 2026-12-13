import { test, expect } from "bun:test";

import { PROTOCOL_VERSION } from "@talktalk/protocol";

import { registerCandidates } from "../attention/candidate-records.ts";
import { registerAttentionObserver } from "../attention/observer.ts";
import { registerItems, readItem } from "../attention/records.ts";
import { TOKEN_A } from "../lanes/testing/host.ts";
import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import { active } from "./active-fixture.ts";
import { move } from "./domain/task-machine.ts";
import { projectLane } from "./projection.ts";
import { registerRecovery, waitForReplay } from "./recovery.ts";
import { current, decodeTask, update } from "./rows.ts";

test.each(["live", "slow-live", "lost", "exited", "waiting", "waiting-live", "verifying"] as const)(
  "INV-DISPATCH-007 recovery %s",
  async (mode) => {
    const { store, a, path, ports, registry, command } = await active();
    if (mode.startsWith("waiting") || mode === "verifying")
      await store.commit(command("wait"), (ctx) => {
        const t = current(ctx, a.taskId);
        if (!t) throw new Error("missing");
        return {
          result: {},
          ...update(t, move(a, mode === "verifying" ? "verifying" : "waiting_approval"), "fixture", {
            turnComplete: true,
            requests: [{ key: "A" }],
          }),
        };
      });
    store.close();
    const reopened = Store.open({ path, registry, ports });
    const steps: string[] = [];
    const live = mode.endsWith("live");
    let probes = 0;
    const watch = registerRecovery(reopened, {
      restore: () => false,
      probe: async (laneId) =>
        mode === "slow-live" && probes++ === 0
          ? { state: "unresponsive", journalHead: 12 }
          : mode === "lost"
            ? { state: "lost", journalHead: 0 }
            : {
                state: "live",
                status: {
                  type: "lane.status",
                  laneId,
                  connEpoch: 1,
                  agentRunning: live,
                  agentPid: live ? 2 : null,
                  journalHead: 20,
                  nonce: 0,
                  journalAvailable: true,
                },
              },
      replay: async (_id, head) => {
        steps.push("replay:" + head);
      },
      attach: async () => {
        steps.push("attach");
      },
      clear: () => {
        steps.push("clear");
        return {};
      },
    });
    try {
      await runRecovery(reopened);
      const hooks = await watch();
      const row = reopened.snapshot(["tasks"]).rows[0];
      if (live) {
        expect(reopened.outbox.rows().some((r) => r.type === "dispatch.stop")).toBe(false);
        expect(steps).toEqual(["replay:20", "attach"]);
        expect(row?.state).toBe(mode !== "waiting-live" ? "running" : "waiting_approval");
        expect(row?.fields["redactionWarning"]).toBe("exact-value redaction unavailable");
      } else if (mode === "waiting") {
        expect(row).toMatchObject({ state: "failed", reason: "agent_exit" });
        expect(steps).toContain("clear");
      } else if (mode === "verifying")
        expect(row).toMatchObject({ state: "verifying", fields: { sessionEnded: true } });
      else
        expect(row).toMatchObject({
          state: "outcome_unknown",
          reason: mode === "lost" ? "lane_host_lost" : "lost_contact",
        });
      expect(hooks.errors()).toEqual([]);
      hooks.close();
    } finally {
      reopened.close();
    }
  },
);

test("INV-DISPATCH-007 stalled replay expires and removes its listener", async () => {
  const { store, a, ports } = await active();
  let listeners = 0;
  try {
    const baseline = ports.time.pending();
    const pending = waitForReplay(
      store,
      {
        acked: () => 0,
        onEvent: () => {
          listeners++;
          return () => {
            listeners--;
          };
        },
      },
      a.laneId,
      5,
    );
    const caught = pending.catch((e: unknown) => e);
    ports.time.advance(30000);
    expect(listeners).toBe(0);
    expect(await caught).toMatchObject({ code: "replay_timeout", laneId: a.laneId, head: 5 });
    expect(ports.time.pending()).toBe(baseline);
  } finally {
    store.close();
  }
});

test.each(["probe", "replay", "probe rejection", "disconnect", "attach rejection"])(
  "INV-DISPATCH-007 a stuck host does not block later lanes or recovery hooks during %s",
  async (mode) => {
    const { store, path, registry, ports, command, start } = await active();
    expect((await start("/fixture/repo", "b".repeat(40), "second")).ok).toBe(true);
    const extra = store.snapshot(["tasks"]).rows.find((row) => row.fields["changeId"] === "second");
    if (!extra) throw new Error("missing second task");
    const running = await store.commit(command("fixture.running"), (ctx) => {
      const t = current(ctx, extra.id);
      if (!t) throw new Error("missing attempt");
      return {
        result: {},
        ...update(t, move(t.a, "running"), "fixture", { connEpoch: 1 }),
        supersede: [{ serialKey: "attempt:" + t.a.attemptId, reason: "fixture", decider: "fixture" }],
      };
    });
    expect(running.ok).toBe(true);
    store.close();
    registerItems(registry);
    registerCandidates(registry);
    registerAttentionObserver(registry);
    const core = Store.open({ path, registry, ports });
    try {
      const [first, second] = core.snapshot(["tasks"]).rows.map(decodeTask);
      if (!first || !second) throw new Error("need two tasks");
      let stuck = true;
      let waiting = Promise.withResolvers<void>();
      const steps: string[] = [];
      const watch = registerRecovery(core, {
        restore: () => true,
        probe: async (laneId) => {
          if (stuck && laneId === first.a.laneId && mode === "probe rejection") throw new Error("Probe rejected");
          return mode === "probe" && stuck && laneId === first.a.laneId
            ? { state: "unresponsive", journalHead: 12 }
            : {
                state: "live",
                status: {
                  type: "lane.status",
                  laneId,
                  connEpoch: 1,
                  agentRunning: true,
                  agentPid: 2,
                  journalHead: 20,
                  nonce: 0,
                  journalAvailable: true,
                },
              };
        },
        replay: async (lane) => {
          if (mode === "disconnect" && stuck && lane === first.a.laneId)
            return waitForReplay(
              core,
              {
                acked: () => 0,
                onEvent: (fn) => {
                  queueMicrotask(() =>
                    fn({
                      kind: "closed",
                      laneId: lane,
                      hello: {
                        type: "lane.hello",
                        laneId: lane,
                        laneToken: TOKEN_A,
                        protocolVersion: PROTOCOL_VERSION,
                        hostPid: 42,
                        agentPid: 2,
                        connEpoch: 1,
                        journalHead: 20,
                      },
                    }),
                  );
                  return () => {};
                },
              },
              lane,
              20,
            );
          if (mode === "replay" && stuck && lane === first.a.laneId) {
            waiting.resolve();
            return new Promise<void>(() => {});
          }
          steps.push("replay:" + lane);
        },
        attach: async (task) => {
          if (stuck && task.a.laneId === first.a.laneId && mode === "attach rejection")
            throw new Error("Attach rejected");
          steps.push("attach:" + task.a.laneId);
        },
      });
      registry.registerRecoveryHook("later", 30, async () => {
        steps.push("later");
      });
      const lane = () => core.snapshot(["tasks"]).rows.find((row) => row.id === first.a.taskId);
      const open = () =>
        core
          .snapshot(["attention"])
          .records.map(readItem)
          .filter((item) => item.state === "open");
      const boot = async () => {
        waiting = Promise.withResolvers<void>();
        const result = runRecovery(core);
        if (mode === "replay" && stuck) {
          await waiting.promise;
          ports.time.advance(30000);
        }
        await result;
      };
      await boot();
      expect(steps).toEqual([
        ...(mode === "attach rejection" ? ["replay:" + first.a.laneId] : []),
        "replay:" + second.a.laneId,
        "attach:" + second.a.laneId,
        "later",
      ]);
      const hooks = await watch();
      try {
        const row = lane();
        if (!row) throw new Error("missing row");
        expect(row.fields["reconnectPending"]).toBe(true);
        expect(projectLane(row)).toMatchObject({ reviewItemsOpen: 1, lastProgress: expect.stringContaining("连接") });
        expect(open()).toMatchObject([
          { kind: "blocked", origin: { taskId: first.a.taskId, attemptId: first.a.attemptId } },
        ]);
        await boot();
        expect(open()).toHaveLength(1);
        expect(core.outbox.rows().some((r) => r.type === "dispatch.stop" || r.type.startsWith("agent."))).toBe(false);
        stuck = false;
        await runRecovery(core);
        expect(steps).toContain("attach:" + first.a.laneId);
        expect(lane()?.state).toBe("running");
        expect(lane()?.fields["reconnectPending"]).toBeUndefined();
        expect(open()).toHaveLength(0);
        expect(hooks.errors()).toEqual([]);
      } finally {
        hooks.close();
      }
    } finally {
      core.close();
    }
  },
);
