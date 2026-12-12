import { expect, test } from "bun:test";

import * as fc from "fast-check";

import { readCandidate } from "./candidate-records.ts";
import { NotificationWorker } from "./candidate.ts";
import { FakeNotificationPoster } from "./poster.ts";
import { ShellPresence, type PresenceSink } from "./suppress.ts";
import { enter, observedFixture } from "./testing/observed.ts";
import { fakePermission } from "./testing/permission.ts";

test.each([
  { connected: false, focused: false, visible: false, posted: true },
  { connected: true, focused: false, visible: true, posted: true },
  { connected: true, focused: true, visible: true, posted: false },
  { connected: true, focused: true, visible: false, posted: true },
])("core suppresses only a focused visible item: %j", async (state) => {
  const store = observedFixture().open(),
    presence = new ShellPresence(() => 0),
    poster = new FakeNotificationPoster();
  if (state.connected) presence.connected("shell");
  presence.presence("shell", {
    type: "presence",
    focused: state.focused,
    visible: state.visible ? [{ entity: "question", id: "question_visible" }] : [],
  });
  await enter(store, "question", "question_visible", "pending");
  await new NotificationWorker(store, {
    poster,
    permission: fakePermission(),
    suppress: (candidate) => presence.isVisible(candidate),
  }).runOnce();
  expect(poster.calls.length).toBe(state.posted ? 1 : 0);
  store.close();
});

test("disconnected shells and delayed frames cannot suppress; another connected focused shell can", () => {
  const presence = new ShellPresence(() => 0),
    sink: PresenceSink = presence;
  const frame = { type: "presence" as const, focused: true, visible: [{ entity: "task" as const, id: "task_x" }] };
  sink.connected("first");
  sink.presence("first", frame);
  sink.disconnected("first");
  sink.presence("first", frame);
  expect(presence.isVisible({ entity: "task", id: "task_x" })).toBe(false);
  sink.connected("second");
  sink.presence("second", frame);
  expect(presence.isVisible({ entity: "task", id: "task_x" })).toBe(true);
  sink.presence("second", { ...frame, focused: false });
  expect(presence.isVisible({ entity: "task", id: "task_x" })).toBe(false);
});

// Four deterministic batches retain 100 total sequences without putting all SQLite fixtures
// inside one 5-second test deadline when the fast gate runs package tests and reruns together.
test.each([301, 302, 303, 304])(
  "INV-NOTIFY-004: randomized suppression, 25 of 100 sequences (seed=%s)",
  async (seed) => {
    const operation = fc.record({ connected: fc.boolean(), focused: fc.boolean(), visible: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(fc.array(operation, { minLength: 1, maxLength: 8 }), async (steps) => {
        const store = observedFixture({ volatileForTests: true }).open(),
          presence = new ShellPresence(() => 0),
          poster = new FakeNotificationPoster();
        const worker = new NotificationWorker(store, {
          poster,
          permission: fakePermission(),
          suppress: (candidate) => presence.isVisible(candidate),
        });
        let expected = 0;
        for (const step of steps) {
          const id = store.ports.ids.id("question");
          if (step.connected) presence.connected("shell");
          else presence.disconnected("shell");
          presence.presence("shell", {
            type: "presence",
            focused: step.focused,
            visible: step.visible ? [{ entity: "question", id }] : [],
          });
          const suppressed = step.connected && step.focused && step.visible;
          if (!suppressed) expected += 1;
          await enter(store, "question", id, "pending");
          await worker.runOnce();
          expect(poster.calls).toHaveLength(expected);
          expect(
            store
              .snapshot(["notification_candidates"])
              .records.map(readCandidate)
              .find((candidate) => candidate.id === id)?.status,
          ).toBe(suppressed ? "suppressed" : "posted");
        }
        store.close();
      }),
      { seed, numRuns: 25 },
    );
  },
);

test("INV-NOTIFY-005: stale presence cannot suppress a pending notification forever", async () => {
  const fixture = observedFixture(),
    store = fixture.open();
  const presence = new ShellPresence(() => fixture.ports.clock.wallMs());
  presence.connected("hung");
  presence.presence("hung", {
    type: "presence",
    focused: true,
    visible: [{ entity: "question", id: "question_hung" }],
  });
  const poster = new FakeNotificationPoster();
  const worker = new NotificationWorker(store, {
    poster,
    permission: fakePermission(),
    suppress: (c) => presence.isVisible(c),
  });
  await enter(store, "question", "question_hung", "pending");
  await worker.runOnce();
  expect(poster.calls).toHaveLength(0);
  fixture.ports.time.advance(30_001);
  expect(presence.isVisible({ entity: "question", id: "question_hung" })).toBe(false);
  await worker.runOnce();
  expect(poster.calls).toHaveLength(1);
  store.close();
});

test("INV-NOTIFY-005: provisional suppression rechecks visibility before discarding", async () => {
  const fixture = observedFixture(),
    store = fixture.open(),
    poster = new FakeNotificationPoster();
  let visible = true;
  const worker = new NotificationWorker(store, { poster, permission: fakePermission(), suppress: () => visible });
  await enter(store, "question", "question_provisional", "pending");
  await worker.runOnce();
  visible = false;
  fixture.ports.time.advance(1000);
  await worker.runOnce();
  expect(poster.calls).toHaveLength(1);
  store.close();
});
