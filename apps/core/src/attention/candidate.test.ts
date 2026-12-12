import { expect, test } from "bun:test";

import { CANDIDATE_KIND, readCandidate } from "./candidate-records.ts";
import { NotificationWorker } from "./candidate.ts";
import { needsYouCount } from "./count.ts";
import { FakeNotificationPoster, type PostResult } from "./poster.ts";
import { jsonFields } from "./records.ts";
import { enter, move, observedFixture } from "./testing/observed.ts";
import { fakePermission } from "./testing/permission.ts";

test("INV-NOTIFY-004 INV-NOTIFY-005: workers race once, posted survives restart, handled before claim expires", async () => {
  const fixture = observedFixture();
  let store = fixture.open();
  const poster = new FakeNotificationPoster(),
    permission = fakePermission();
  await enter(store, "question", "question_race", "pending");
  const workers = [1, 2].map(() => new NotificationWorker(store, { poster, permission }));
  await Promise.all(workers.map((worker) => worker.runOnce()));
  expect(poster.calls).toHaveLength(1);
  const candidate = store.snapshot(["notification_candidates"]).records.map(readCandidate)[0];
  expect(candidate).toMatchObject({ status: "posted", attempts: 1, result: "posted" });
  expect(poster.calls[0]?.identifier).toBe(candidate?.key);
  store.close();
  store = fixture.open();
  await new NotificationWorker(store, { poster, permission }).runOnce();
  expect(poster.calls).toHaveLength(1);
  await enter(store, "question", "question_handled", "pending");
  await move(store, "question", "question_handled", "superseded", "cleared");
  await new NotificationWorker(store, { poster, permission }).runOnce();
  expect(poster.calls).toHaveLength(1);
  expect(
    store
      .snapshot(["notification_candidates"])
      .records.map(readCandidate)
      .find((row) => row.id === "question_handled")?.status,
  ).toBe("expired");
  store.close();
});

test.each(["failed", "poster_timeout", "poster_unavailable"] satisfies PostResult[])(
  "INV-NOTIFY-005: %s stops at three attempts",
  async (result) => {
    const fixture = observedFixture();
    const store = fixture.open(),
      poster = new FakeNotificationPoster();
    poster.result = result;
    await enter(store, "question", "question_bound", "pending");
    const worker = new NotificationWorker(store, { poster, permission: fakePermission() });
    for (let n = 0; n < 5; n += 1) {
      await worker.runOnce();
      fixture.ports.time.advance(1000);
    }
    expect(poster.calls).toHaveLength(3);
    expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]).toMatchObject({
      attempts: 3,
      result,
    });
    expect(store.snapshot(["attention"]).records).toHaveLength(1);
    store.close();
  },
);

test("INV-NOTIFY-005: denied stays pending without attempts; a new authorized observation posts once", async () => {
  const store = observedFixture().open(),
    poster = new FakeNotificationPoster(),
    permission = fakePermission("denied");
  await enter(store, "question", "question_permission", "pending");
  const worker = new NotificationWorker(store, { poster, permission });
  await worker.runOnce();
  await worker.runOnce();
  expect(poster.calls).toHaveLength(0);
  expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]).toMatchObject({
    status: "pending",
    attempts: 0,
    result: "permission_denied",
  });
  permission.set("authorized");
  await worker.runOnce();
  await worker.runOnce();
  expect(poster.calls).toHaveLength(1);
  store.close();
});

test.each(["permission_denied", "permission_not_determined"] satisfies PostResult[])(
  "INV-NOTIFY-005: poster %s waits for a newer permission observation",
  async (result) => {
    const store = observedFixture().open(),
      poster = new FakeNotificationPoster(),
      permission = fakePermission();
    poster.result = result;
    await enter(store, "question", "question_poster_permission", "pending");
    const worker = new NotificationWorker(store, { poster, permission });
    await worker.runOnce();
    await worker.runOnce();
    expect(poster.calls).toHaveLength(1);
    expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]).toMatchObject({
      attempts: 0,
      result,
    });
    poster.result = "posted";
    permission.set("provisional");
    await worker.runOnce();
    expect(poster.calls).toHaveLength(2);
    store.close();
  },
);

test("INV-NOTIFY-004: expired claim reuses identifier and increments epoch", async () => {
  const fixture = observedFixture(),
    store = fixture.open(),
    poster = new FakeNotificationPoster();
  await enter(store, "question", "question_lease", "pending");
  await store.transact("test.crash", "code:test", (_scope, ctx) => {
    const row = ctx.records(CANDIDATE_KIND)[0];
    if (!row) throw new Error("missing candidate");
    return {
      value: null,
      writes: {
        records: [
          {
            op: "update",
            kind: CANDIDATE_KIND,
            id: row.id,
            expectedVersion: row.version,
            fields: jsonFields({
              candidate: {
                ...readCandidate(row),
                status: "claimed",
                attempts: 1,
                epoch: 1,
                leaseUntil: ctx.nowMs + 100,
              },
            }),
            decider: "code:test",
          },
        ],
      },
    };
  });
  const worker = new NotificationWorker(store, { poster, permission: fakePermission() });
  expect(await worker.runOnce()).toBe(false);
  fixture.ports.time.advance(101);
  await worker.runOnce();
  const candidate = store.snapshot(["notification_candidates"]).records.map(readCandidate)[0];
  expect(candidate).toMatchObject({ epoch: 2, status: "posted" });
  expect(poster.calls[0]?.identifier).toBe(candidate?.key);
  store.close();
});

test("observer adds no more than six writes to an item-creating transition", async () => {
  let count = 0,
    armed = false;
  const fixture = observedFixture({
    afterStatement: (n) => {
      if (armed) count = n;
    },
  });
  const store = fixture.open();
  armed = true;
  await enter(store, "question", "question_cost", "pending");
  // State + audit + receipt = three; item + audit + candidate + audit = four observer writes.
  expect(count).toBeLessThanOrEqual(9);
  expect(count).toBeGreaterThan(3);
  store.close();
});

test("INV-NOTIFY-005: a hanging poster times out on the injected clock and a late success cannot rewrite it", async () => {
  const fixture = observedFixture(),
    store = fixture.open();
  await enter(store, "question", "question_timeout", "pending");
  let resolve: ((value: PostResult) => void) | undefined;
  const pending = new Promise<PostResult>((done) => {
    resolve = done;
  });
  const worker = new NotificationWorker(store, { poster: { post: () => pending }, permission: fakePermission() });
  const { drive } = await import("../kernel/fakes.ts");
  await drive(fixture.ports.time, worker.runOnce());
  expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]).toMatchObject({
    result: "poster_timeout",
    attempts: 1,
  });
  resolve?.("posted");
  await pending;
  expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]?.result).toBe("poster_timeout");
  store.close();
});

test("worker start observes newly committed candidates and permission grants; stop removes subscriptions", async () => {
  const fixture = observedFixture(),
    store = fixture.open(),
    poster = new FakeNotificationPoster(),
    permission = fakePermission("denied");
  const worker = new NotificationWorker(store, { poster, permission });
  worker.start();
  fixture.ports.time.advance(0);
  await worker.idle();
  await enter(store, "question", "question_auto", "pending");
  fixture.ports.time.advance(0);
  await worker.idle();
  expect(poster.calls).toHaveLength(0);
  permission.set("authorized");
  fixture.ports.time.advance(0);
  await worker.idle();
  expect(poster.calls).toHaveLength(1);
  worker.stop();
  await enter(store, "question", "question_stopped", "pending");
  fixture.ports.time.advance(1000);
  await worker.idle();
  expect(poster.calls).toHaveLength(1);
  expect(worker.failures).toEqual([]);
  store.close();
});

test("INV-NOTIFY-005: permission source restart with a lower revision can post pending candidates", async () => {
  const fixture = observedFixture();
  let store = fixture.open();
  const poster = new FakeNotificationPoster(),
    permission = fakePermission("denied");
  for (let n = 0; n < 10; n += 1) permission.set("denied");
  await enter(store, "question", "question_permission_restart", "pending");
  await new NotificationWorker(store, { poster, permission }).runOnce();
  store.close();
  store = fixture.open();
  const restarted = new NotificationWorker(store, { poster, permission: fakePermission("authorized") });
  await restarted.runOnce();
  await restarted.runOnce();
  expect(poster.calls).toHaveLength(1);
  store.close();
});

test("INV-NOTIFY-005: unavailable poster backs off exponentially and exposes exhausted delivery", async () => {
  const fixture = observedFixture(),
    store = fixture.open(),
    poster = new FakeNotificationPoster();
  poster.result = "poster_unavailable";
  await enter(store, "question", "question_unavailable", "pending");
  const worker = new NotificationWorker(store, { poster, permission: fakePermission() });
  await worker.runOnce();
  fixture.ports.time.advance(1000);
  await worker.runOnce();
  fixture.ports.time.advance(1000);
  await worker.runOnce();
  expect(poster.calls).toHaveLength(2);
  fixture.ports.time.advance(1000);
  await worker.runOnce();
  expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]?.status).toBe("exhausted");
  expect(needsYouCount(store).items[0]?.context.text).toContain("系统通知暂不可用");
  worker.start();
  poster.result = "posted";
  poster.available();
  await worker.idle();
  fixture.ports.time.advance(0);
  await worker.idle();
  expect(poster.calls).toHaveLength(4);
  expect(needsYouCount(store).items[0]?.context.text).not.toContain("系统通知暂不可用");
  worker.stop();
  store.close();
});

test("INV-NOTIFY-005: synchronous poster failure is recorded rather than abandoning the claim", async () => {
  const store = observedFixture().open();
  await enter(store, "question", "question_sync_failure", "pending");
  const worker = new NotificationWorker(store, {
    permission: fakePermission(),
    poster: {
      post: () => {
        throw new Error("poster unavailable");
      },
    },
  });
  expect(await worker.runOnce()).toBe(true);
  expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]).toMatchObject({
    result: "failed",
    status: "pending",
  });
  store.close();
});

test("INV-NOTIFY-004: availability recovery cannot hide an in-flight drain from idle", async () => {
  const fixture = observedFixture(),
    store = fixture.open();
  await enter(store, "question", "question_available_race", "pending");
  const posting = Promise.withResolvers<PostResult>(),
    entered = Promise.withResolvers<void>();
  let available: (() => void) | undefined;
  const worker = new NotificationWorker(store, {
    permission: fakePermission(),
    poster: {
      subscribeAvailable(listener) {
        available = listener;
        return () => {};
      },
      post() {
        entered.resolve();
        return posting.promise;
      },
    },
  });
  worker.start();
  fixture.ports.time.advance(0);
  await entered.promise;
  available?.();
  let idleResolved = false;
  const waiting = worker.idle().then(() => {
    idleResolved = true;
    return undefined;
  });
  // A serialized transaction is the barrier for any recovery started by availability.
  await store.transact("test.barrier", "code:test", () => ({ value: null }));
  await store.transact("test.recovery_observed", "code:test", () => ({ value: null }));
  const resolvedBeforePost = idleResolved;
  posting.resolve("posted");
  await waiting;
  // Flush a queued wake as well, then clean up even if the regression assertion fails.
  fixture.ports.time.advance(0);
  await worker.idle();
  const status = store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]?.status;
  worker.stop();
  store.close();
  expect(resolvedBeforePost).toBe(false);
  expect(status).toBe("posted");
  expect(worker.failures).toEqual([]);
});
