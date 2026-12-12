import { test, expect } from "bun:test";

import { template } from "../authz/testing/builders.ts";
import { active } from "./active-fixture.ts";
import { registerBudget } from "./budget.ts";
import { repair } from "./domain/fix-rounds.ts";
import { move } from "./domain/task-machine.ts";
import { current, update } from "./rows.ts";
import { repairTurn } from "./verification-port.ts";

test.each(["maxTurns", "wallClock"])(
  "INV-DISPATCH-014 %s ends work before further turn or verification",
  async (limit) => {
    const { a, store, ports, read, registry, command } = await active(
      template({ budget: { maxTurns: 1, maxFixRounds: 2, wallClockMs: 500 } }),
    );
    try {
      registerBudget(registry);
      if (limit === "wallClock") {
        ports.time.advance(499);
        await store.settled();
        expect(read()?.state).toBe("running");
        ports.time.advance(1);
        await store.settled();
      } else {
        await store.commit(command("fixture"), (ctx) => {
          const t = current(ctx, a.taskId);
          if (!t) throw new Error("missing");
          return { result: {}, ...update(t, move(a, "verifying"), "fixture") };
        });
        await store.commit(command("fix"), (ctx) => {
          const t = current(ctx, a.taskId);
          if (!t) throw new Error("missing");
          return { result: {}, ...repairTurn(t, repair(t.a, "code_fail", 2, true), "fix") };
        });
      }
      expect(read()).toMatchObject({ state: "failed", reason: "timeout", fields: { endedBy: limit, used: 0 } });
      expect(
        store.outbox
          .rows()
          .filter((r) => r.status === "pending")
          .map((r) => r.type),
      ).toEqual(["agent.interrupt", "dispatch.stop"]);
    } finally {
      store.close();
    }
  },
);
