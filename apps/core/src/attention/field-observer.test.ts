import { expect, test } from "bun:test";

import { readCandidate } from "./candidate-records.ts";
import { NotificationWorker } from "./candidate.ts";
import { FakeNotificationPoster } from "./poster.ts";
import { verifyFirstGreen } from "./testing/ci-first-green.ts";
import { enter, move, observedFixture, originFields } from "./testing/observed.ts";
import { fakePermission } from "./testing/permission.ts";

test("INV-NOTIFY-001: CI first green while awaiting_merge notifies once through the real store", verifyFirstGreen);

test("INV-NOTIFY-003: CI first green waits through unrelated fields and FieldPatch removal", async () => {
  const store = observedFixture().open();
  try {
    await enter(store, "task", "task_fields", "awaiting_merge", {
      ...originFields(store),
      pr: { number: 1, ci: "pending" },
    });
    for (const fields of [{ title: "Updated title" }, { pr: undefined }]) {
      expect((await move(store, "task", "task_fields", "awaiting_merge", undefined, fields)).ok).toBe(true);
      expect(store.snapshot(["notification_candidates"]).records).toHaveLength(0);
    }
    expect(Object.hasOwn(store.snapshot(["tasks"]).rows[0]?.fields ?? {}, "pr")).toBe(false);
    expect(
      (await move(store, "task", "task_fields", "awaiting_merge", undefined, { pr: { number: 1, ci: "green" } })).ok,
    ).toBe(true);
    expect(store.snapshot(["notification_candidates"]).records).toHaveLength(1);
    // No old value is needed: remove and re-add green while preserving (entity,id,state,since).
    await move(store, "task", "task_fields", "awaiting_merge", undefined, { pr: undefined });
    await move(store, "task", "task_fields", "awaiting_merge", undefined, { pr: { number: 1, ci: "green" } });
    expect(store.snapshot(["notification_candidates"]).records).toHaveLength(1);
    expect(store.snapshot(["attention"]).records).toHaveLength(1);
  } finally {
    store.close();
  }
});

test.each([
  ["green", "failed"],
  ["failed", "green"],
] as const)("INV-NOTIFY-001: CI outcome changes %s to %s notify each event, repeats dedupe", async (first, second) => {
  const fixture = observedFixture(),
    store = fixture.open();
  const poster = new FakeNotificationPoster();
  const worker = new NotificationWorker(store, { poster, permission: fakePermission() });
  await enter(
    store,
    "task",
    "task_outcomes",
    "awaiting_merge",
    {
      ...originFields(store),
      pr: { number: 1, ci: first },
    },
    first === "failed" ? "ci_failed" : undefined,
  );
  await worker.runOnce();
  for (const ci of [second, second, first]) {
    expect(
      (
        await move(store, "task", "task_outcomes", "awaiting_merge", ci === "failed" ? "ci_failed" : undefined, {
          pr: { number: 1, ci },
        })
      ).ok,
    ).toBe(true);
    await worker.runOnce();
  }
  expect(poster.calls).toHaveLength(3);
  expect(new Set(poster.calls.map((c) => c.identifier)).size).toBe(3);
  fixture.ports.time.advance(1);
  await move(store, "task", "task_outcomes", "finalizing");
  await move(store, "task", "task_outcomes", "awaiting_merge", first === "failed" ? "ci_failed" : undefined);
  await worker.runOnce();
  expect(poster.calls).toHaveLength(4);
  store.close();
});

test("INV-NOTIFY-005: a green candidate is not posted after CI becomes pending", async () => {
  const store = observedFixture().open(),
    poster = new FakeNotificationPoster();
  await enter(store, "task", "task_stale_green", "awaiting_merge");
  await move(store, "task", "task_stale_green", "awaiting_merge", undefined, { pr: { number: 1, ci: "pending" } });
  const worker = new NotificationWorker(store, { poster, permission: fakePermission() });
  await worker.runOnce();
  expect(poster.calls).toHaveLength(0);
  expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]?.status).toBe("expired");
  store.close();
});

test("INV-NOTIFY-001: same-millisecond state re-entry creates a fresh candidate", async () => {
  const store = observedFixture().open(),
    poster = new FakeNotificationPoster();
  const worker = new NotificationWorker(store, { poster, permission: fakePermission() });
  await enter(store, "task", "task_same_ms", "failed");
  await worker.runOnce();
  const since = store.snapshot(["tasks"]).rows[0]?.since;
  expect(await move(store, "task", "task_same_ms", "queued")).toMatchObject({ ok: true });
  expect(await move(store, "task", "task_same_ms", "failed")).toMatchObject({ ok: true });
  expect(store.snapshot(["tasks"]).rows[0]?.since).toBe(since);
  await worker.runOnce();
  expect(poster.calls).toHaveLength(2);
  expect(new Set(poster.calls.map((c) => c.identifier)).size).toBe(2);
  store.close();
});
