import { expect, test } from "bun:test";

import { ATTENTION_KINDS, type Tier } from "@talktalk/protocol";
import * as fc from "fast-check";

import { createItem, reduceItem, type ItemEvent } from "./item.ts";

const at = "2026-12-10T00:00:00.000Z";
const base = {
  id: "attention_test" as const,
  origin: {
    taskId: "task_test" as const,
    attemptId: "attempt_test" as const,
    generation: 1,
    requestKey: "lane_test/1/n1" as const,
  },
  subject: { entity: "question" as const, id: "question_test" },
  dedupeKey: "test",
  context: { agent: "Codex", lane: "lane_test", changeId: "attention-notifications", text: "Which option?" },
  since: at,
};
const question = () => createItem({ ...base, kind: "question", choices: [{ id: "a", label: "A" }] });

test.each([1, 2, 3] satisfies Tier[])("approval tier %s offers only code decisions", (tier) => {
  const item = createItem({ ...base, subject: { entity: "approval", id: "approval_test" }, kind: "approval", tier });
  expect(item.options.map((option) => option.id)).toEqual(
    tier === 3 ? ["allow_once", "deny"] : ["allow_once", "allow_for_task", "deny"],
  );
  expect(item.freeText).toBe(false);
  expect(item.context).toEqual(base.context);
});

test.each(ATTENTION_KINDS.filter((kind) => kind !== "approval" && kind !== "question"))(
  "%s is navigational",
  (kind) => {
    const item = createItem({ ...base, kind, displayState: "awaiting_review" });
    expect([item.answerable, item.freeText, item.options.length]).toEqual([false, false, 0]);
    expect(reduceItem(item, { type: "answer", at })).toBe(item);
    expect(reduceItem(item, { type: "origin_closed", at, state: "done", resolvedByOwner: true })).toMatchObject({
      state: "answered",
      decider: "owner",
    });
  },
);

test("question display, context, choices and delivery failure keep the same identity", () => {
  const item = question();
  expect(item).toMatchObject({ state: "open", displayState: "pending", subject: base.subject, freeText: true });
  const sent = reduceItem(item, { type: "answer", at });
  const reopened = reduceItem(sent, { type: "delivery_failed", at, reason: "agent_disconnected" });
  expect(reopened).toMatchObject({
    id: item.id,
    dedupeKey: item.dedupeKey,
    state: "open",
    displayState: "delivery_failed",
  });
  const settled = reduceItem(sent, { type: "origin_closed", at, state: "answered", resolvedByOwner: true });
  expect(reduceItem(settled, { type: "delivery_failed", at, reason: "agent_disconnected" })).toBe(settled);
  expect(() =>
    createItem({ ...base, kind: "question", choices: [], subject: { entity: "task", id: "task_test" } }),
  ).toThrow("question display entity");
});

test("reducer emits only the listed lifecycle transitions over arbitrary event sequences", () => {
  const events: ItemEvent[] = [
    { type: "answer", at },
    { type: "delivery_failed", at, reason: "agent_disconnected" },
    { type: "origin_closed", at, state: "superseded", reason: "cleared", resolvedByOwner: false },
    { type: "origin_closed", at, state: "answered", resolvedByOwner: true },
  ];
  fc.assert(
    fc.property(fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 100 }), (steps) => {
      let item = question();
      for (const step of steps) {
        const event = events[step];
        if (!event) throw new Error("missing event");
        const next = reduceItem(item, event);
        expect(
          {
            open: ["open", "answered", "superseded"],
            answered: ["answered", "open", "superseded"],
            superseded: ["superseded"],
          }[item.state],
        ).toContain(next.state);
        if (item.state !== "open" && next.state === "open") {
          expect(event.type).toBe("delivery_failed");
          expect(item.displayState).toBe("sending");
        }
        expect(next.id).toBe(item.id);
        item = next;
      }
    }),
    { seed: 101, numRuns: 100 },
  );
});
