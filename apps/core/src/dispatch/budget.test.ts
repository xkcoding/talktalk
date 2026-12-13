import { test, expect } from "bun:test";

import { template } from "../authz/testing/builders.ts";
import { active } from "./active-fixture.ts";
import { registerBudget } from "./budget.ts";
import { cancel } from "./cancel.ts";
import { repair } from "./domain/fix-rounds.ts";
import { move } from "./domain/task-machine.ts";
import { projectLane } from "./projection.ts";
import { review, finalize, registerFinalize } from "./review-actions.ts";
import { current, update } from "./rows.ts";
import { verifying, sampleCandidate as c } from "./verification-fixture.ts";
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

test.each(["awaiting_review", "merge_conflict", "remote_diverged"] as const)(
  "INV-DISPATCH-014 expiry preserves passed %s",
  async (mode) => {
    const { store, registry, read, report, ports, a, command, commit } = await verifying();
    try {
      registerBudget(registry);
      registerFinalize(registry, async () => {});
      // With rounds left a conflict immediately resumes active work, which should time out.
      if (mode === "merge_conflict") await commit((t) => update(t, { ...t.a, fixRounds: 2 }, "fixture"));
      await report("pass");
      if (mode !== "awaiting_review") {
        await store.commit(command("task.accept"), review(a.taskId, { type: "accept", candidateSha: c.candidateSha }));
        await store.commit(
          command("finalize.blocked", "module:verification"),
          finalize(a.taskId, a.attemptId, c, { type: "blocked", reason: mode }),
        );
      }
      ports.time.advance(3600001);
      await store.settled();
      expect(read()?.state).toBe(mode === "awaiting_review" ? mode : "blocked");
      expect(read()?.fields["evidence"]).toMatchObject({ outcome: "pass" });
      if (mode === "awaiting_review")
        expect(
          (await store.commit(command("task.sendBack"), review(a.taskId, { type: "sendBack", note: "retry" }))).ok,
        ).toBe(false);
      expect(
        store.outbox.rows().filter((r) => ["agent.interrupt", "agent.turn", "dispatch.stop"].includes(r.type)),
      ).toHaveLength(0);
    } finally {
      store.close();
    }
  },
);

test.each(["before report", "before timer"])(
  "INV-DISPATCH-014 expired merge conflict needs owner action %s",
  async (when) => {
    const { store, registry, read, report, ports, a, command } = await verifying();
    try {
      registerBudget(registry);
      registerFinalize(registry, async () => {});
      await report("pass");
      await store.commit(command("task.accept"), review(a.taskId, { type: "accept", candidateSha: c.candidateSha }));
      if (when === "before report") ports.time.jumpWall(3600001);
      const blocked = await store.commit(
        command("finalize.blocked", "module:verification"),
        finalize(a.taskId, a.attemptId, c, { type: "blocked", reason: "merge_conflict" }),
      );
      expect(blocked.ok).toBe(true);
      if (when === "before timer") ports.time.jumpWall(3600001);
      ports.time.advance(1);
      await store.settled();
      const row = read();
      if (!row) throw new Error("missing task");
      expect(projectLane(row)).toMatchObject({
        state: "blocked",
        reason: "merge_conflict",
        reviewItemsOpen: 1,
        lastProgress: expect.stringContaining("取消"),
        candidate: c,
      });
      expect(row.fields["evidence"]).toMatchObject({ outcome: "pass" });
      expect(row.fields["used"]).toBe(0);
      expect(store.outbox.rows().some((r) => r.type === "agent.turn")).toBe(false);
      expect((await store.commit(command("task.cancel"), cancel(a.taskId))).ok).toBe(true);
      expect(read()?.state).toBe("cancelled");
    } finally {
      store.close();
    }
  },
);
