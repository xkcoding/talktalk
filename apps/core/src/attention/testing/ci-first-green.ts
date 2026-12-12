// Real-store regression, run by normal gates and by this standalone acceptance command.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { notificationKey } from "@talktalk/protocol";

import { readCandidate } from "../candidate-records.ts";
import { NotificationWorker } from "../candidate.ts";
import { FakeNotificationPoster } from "../poster.ts";
import { enter, move, observedFixture, originFields } from "./observed.ts";
import { fakePermission } from "./permission.ts";

export async function verifyFirstGreen(): Promise<void> {
  const store = observedFixture().open();
  try {
    assert.equal(
      (
        await enter(store, "task", "task_merge", "awaiting_merge", {
          ...originFields(store),
          pr: { number: 1, ci: "pending" },
        })
      ).ok,
      true,
    );
    assert.equal(store.snapshot(["notification_candidates"]).records.length, 0);
    const since = store.snapshot(["tasks"]).rows[0]?.since;
    assert.ok(since);
    const atPublication: number[] = [];
    const unsubscribe = store.subscribe(["tasks"], () => {
      atPublication.push(store.snapshot(["notification_candidates"]).records.length);
    });
    const outcome = await move(store, "task", "task_merge", "awaiting_merge", undefined, {
      pr: { number: 1, ci: "green" },
    });
    unsubscribe();
    assert.equal(outcome.ok, true);
    assert.deepEqual(atPublication, [1], "candidate must exist when the origin commit is published");
    assert.equal(
      store.snapshot(["notification_candidates"]).records.length,
      1,
      "CI first green must create one candidate in its commit",
    );
    const record = store.snapshot(["notification_candidates"]).records[0];
    assert.ok(record);
    assert.equal(readCandidate(record).key, notificationKey("task", "task_merge", "awaiting_merge", since));
    assert.ok(store.auditTrail(record.kind, record.id).every((entry) => entry.seq <= (outcome.receipt?.seq ?? -1)));
    const poster = new FakeNotificationPoster();
    const worker = new NotificationWorker(store, { poster, permission: fakePermission() });
    await worker.runOnce();
    assert.equal(poster.calls.length, 1);
    // Actual changed PR field (not a no-op) calls the observer again while CI remains green.
    for (const pr of [
      { number: 1, ci: "green", title: "Updated" },
      { title: "Updated", ci: "green", number: 1 },
    ]) {
      assert.equal((await move(store, "task", "task_merge", "awaiting_merge", undefined, { pr })).ok, true);
      await worker.runOnce();
      assert.equal(poster.calls.length, 1, "a second green update must not renotify");
    }
    assert.equal(store.snapshot(["notification_candidates"]).records.length, 1);
    assert.equal(store.snapshot(["attention"]).records.length, 1);
  } finally {
    store.close();
  }
}
if (import.meta.main) {
  // Use the repository's test preload rather than importing testkit into a non-test module.
  const result = Bun.spawnSync(
    [
      "bun",
      "test",
      fileURLToPath(new URL("../field-observer.test.ts", import.meta.url)),
      "--test-name-pattern=CI first green",
    ],
    {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: process.env,
    },
  );
  process.exit(result.exitCode);
}
