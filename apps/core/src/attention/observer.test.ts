import { expect, test } from "bun:test";

import { STATES } from "@talktalk/protocol";

import { attentionStates } from "./catalogue.ts";
import { readItem } from "./records.ts";
import { observedFixture, enter, move, originFields } from "./testing/observed.ts";

test("INV-NOTIFY-001 INV-NOTIFY-003 INV-ATTN-003: registry completeness includes question and synthetic job states", async () => {
  const fixture = observedFixture({ volatileForTests: true });
  const store = fixture.open();
  let expected = 0;
  for (const spec of attentionStates) {
    const id = store.ports.ids.id("task");
    const result = await enter(store, spec.entity, id, spec.state);
    expect(result.ok).toBe(true);
    if (spec.notify !== "never") {
      const conditionalBlocked = spec.entity === "task" && spec.state === "blocked";
      if (!conditionalBlocked) expected += 1;
    }
    expect(store.snapshot(["notification_candidates"]).records).toHaveLength(expected);
    if (spec.kind === "needs_owner" || spec.kind === "unknown")
      expect(
        store
          .snapshot(["attention"])
          .records.map(readItem)
          .some((item) => item.subject.id === id && item.state === "open"),
      ).toBe(true);
  }
  expect(Object.keys(STATES.job.states)).toContain("needs_owner");
  store.close();
});

test.each(["dependency", "owner_input", "merge_conflict", "remote_diverged"])(
  "INV-NOTIFY-003: blocked(%s) follows its conditional rule",
  async (reason) => {
    const store = observedFixture().open();
    expect((await enter(store, "task", "task_blocked", "blocked", originFields(store), reason)).ok).toBe(true);
    const count = reason === "dependency" ? 0 : 1;
    expect(store.snapshot(["notification_candidates"]).records).toHaveLength(count);
    expect(store.snapshot(["attention"]).records).toHaveLength(count);
    store.close();
  },
);

test("INV-ATTN-003: question answer closes, failure reopens the same id; cleared removes attention", async () => {
  const store = observedFixture().open();
  await enter(store, "question", "question_test", "pending");
  const original = store.snapshot(["attention"]).records[0]?.id;
  await move(store, "question", "question_test", "sending", undefined, {}, "owner");
  expect(store.snapshot(["attention"]).records.map(readItem)[0]?.state).toBe("answered");
  await move(store, "question", "question_test", "delivery_failed", "agent_disconnected");
  expect(store.snapshot(["attention"]).records.map(readItem)[0]).toMatchObject({
    id: original,
    state: "open",
    displayState: "delivery_failed",
  });
  await move(store, "question", "question_test", "sending", undefined, {}, "owner");
  await move(store, "question", "question_test", "superseded", "cleared");
  expect(store.snapshot(["attention"]).records.map(readItem)[0]?.state).toBe("superseded");
  store.close();
});

test("INV-NOTIFY-001: pending CI is silent, failed CI notifies; repeated reason makes no duplicate", async () => {
  const store = observedFixture().open();
  await enter(store, "task", "task_merge", "awaiting_merge", {
    ...originFields(store),
    pr: { number: 1, ci: "pending" },
  });
  expect(store.snapshot(["notification_candidates"]).records).toHaveLength(0);
  expect((await move(store, "task", "task_merge", "awaiting_merge", "ci_failed")).ok).toBe(true);
  await move(store, "task", "task_merge", "awaiting_merge", "ci_failed");
  expect(store.snapshot(["notification_candidates"]).records).toHaveLength(1);
  store.close();
});

test("INV-ATTN-003: unclassifiable origins produce audited blocked items; unknown predicates notify", async () => {
  const states = attentionStates.map((spec) =>
    spec.entity === "job" && spec.state === "needs_owner"
      ? Object.assign({}, spec, { notify: { onlyWhen: ["future_predicate"] } })
      : spec,
  );
  const store = observedFixture({}, states).open();
  expect((await enter(store, "job", "job_test", "needs_owner", { runId: "run-1" }, "captcha")).ok).toBe(true);
  expect(store.snapshot(["attention"]).records.map(readItem)[0]?.kind).toBe("blocked");
  expect(
    store.auditTrail("job", "job_test").some((entry) => entry.decider === "rule:attention.unknown_predicate"),
  ).toBe(true);
  expect(store.snapshot(["notification_candidates"]).records).toHaveLength(1);
  store.close();
});
