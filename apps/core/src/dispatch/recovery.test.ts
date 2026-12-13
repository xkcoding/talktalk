import { test, expect } from "bun:test";

import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import { active } from "./active-fixture.ts";
import { move } from "./domain/task-machine.ts";
import { registerRecovery, waitForReplay } from "./recovery.ts";
import { current, update } from "./rows.ts";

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
