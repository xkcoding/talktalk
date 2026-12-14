import { test, expect } from "bun:test";

import { ask, effects } from "../testing/actions.ts";
import { apply, fixture, origin, opened } from "../testing/fixture.ts";
import { flight } from "../testing/journal.ts";
import { choose } from "../testing/owner.ts";
import { endAttempt, lingering } from "./end.ts";
test.each(["pending", "queued", "in_flight"])(
  "INV-APPROVAL-006: cancel %s closes all items and serializes interrupt",
  async (stage) => {
    const h = await fixture(),
      s = h.store;
    await apply(s, () => ({
      changes: [
        {
          op: "update",
          entity: "task",
          id: origin.taskId,
          expectedVersion: 1,
          fields: { approvalTtlMs: 30000 },
          decider: "owner",
        },
      ],
    }));
    await ask(s);
    await ask(s, undefined, opened(42));
    if (stage !== "pending") await choose(s);
    if (stage === "in_flight") expect((await flight(s, effects(h)[0])).ok).toBe(true);
    await apply(s, (ctx) => {
      const end = endAttempt(ctx, origin, true);
      return {
        ...end,
        changes: [
          ...(end.changes ?? []),
          { op: "update", entity: "task", id: origin.taskId, expectedVersion: 3, state: "cancelled", decider: "owner" },
        ],
      };
    });
    const rows = effects(h);
    expect(rows.at(-1)).toMatchObject({ type: "agent.interrupt", serialKey: "attempt:" + origin.attemptId });
    if (stage === "queued") expect(rows[0]?.status).toBe("superseded");
    const states = s.snapshot(["approvals"]).rows;
    expect(states.filter((a) => a.reason === "task_ended")).toHaveLength(stage === "in_flight" ? 1 : 2);
    if (stage === "in_flight") expect(states.some((a) => a.state === "delivery_failed")).toBe(true);
    await apply(s, (ctx) => {
      expect(lingering(ctx, origin.attemptId)).toEqual([]);
      for (const a of states) expect(ctx.timer(a.id)?.armed).toBe(false);
      return {};
    });
    s.close();
  },
);
