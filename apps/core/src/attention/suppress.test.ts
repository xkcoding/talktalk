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
  // The core has not yet observed this item as visible; the shell hangs before the claim.
  fixture.ports.time.advance(30_000);
  expect(presence.isVisible({ entity: "question", id: "question_hung" })).toBe(false);
  await worker.runOnce();
  expect(poster.calls).toHaveLength(1);
  store.close();
});

test("INV-NOTIFY-005: fresh visibility is final after switching apps and restarting", async () => {
  const fixture = observedFixture(),
    store = fixture.open(),
    poster = new FakeNotificationPoster();
  const presence = new ShellPresence(() => fixture.ports.clock.wallMs());
  presence.connected("shell");
  presence.presence("shell", {
    type: "presence",
    focused: true,
    visible: [{ entity: "question", id: "question_seen" }],
  });
  const options = {
    poster,
    permission: fakePermission(),
    suppress: (c: Parameters<ShellPresence["isVisible"]>[0]) => presence.isVisible(c),
  };
  await enter(store, "question", "question_seen", "pending");
  await new NotificationWorker(store, options).runOnce();
  presence.presence("shell", { type: "presence", focused: false, visible: [] });
  fixture.ports.time.advance(30_001);
  await new NotificationWorker(store, options).runOnce();
  expect(poster.calls).toHaveLength(0);
  expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]?.status).toBe("suppressed");
  store.close();
});

test("INV-NOTIFY-005: visible items do not rewrite candidate versions or audit rows on timer ticks", async () => {
  const fixture = observedFixture(),
    store = fixture.open(),
    poster = new FakeNotificationPoster();
  await enter(store, "question", "question_visible_ticks", "pending");
  const worker = new NotificationWorker(store, { poster, permission: fakePermission(), suppress: () => true });
  worker.start();
  fixture.ports.time.advance(0);
  await worker.idle();
  const initial = store.snapshot(["notification_candidates"]).records[0];
  if (!initial) throw new Error("missing candidate");
  expect(readCandidate(initial).status).toBe("suppressed");
  const audits = store.auditTrail("notification.candidate", initial.id).length;
  for (let tick = 0; tick < 25; tick += 1) {
    fixture.ports.time.advance(0);
    await worker.idle();
    fixture.ports.time.advance(1000);
    await worker.idle();
  }
  expect(worker.failures).toEqual([]);
  expect(store.snapshot(["notification_candidates"]).records[0]?.version).toBe(initial.version);
  expect(store.auditTrail("notification.candidate", initial.id)).toHaveLength(audits);
  expect(poster.calls).toHaveLength(0);
  worker.stop();
  store.close();
});
