import { expect, test } from "bun:test";

import { readCandidate } from "../candidate-records.ts";
import { NotificationWorker } from "../candidate.ts";
import { needsYouCount } from "../count.ts";
import { enter, observedFixture } from "../testing/observed.ts";
import { fakePermission } from "../testing/permission.ts";
import { posterFixture } from "./testing.ts";

test.each(["\0", "\u202e"])("invalid content case %# stops after one attempt and stays visible", async (char) => {
  const fixture = observedFixture();
  const store = fixture.open();
  const f = posterFixture();
  let attempts = 0;
  try {
    await enter(store, "question", "question_invalid", "pending");
    const worker = new NotificationWorker(store, {
      permission: fakePermission(),
      poster: {
        post(content) {
          attempts++;
          return f.poster.post({ ...content, identifier: content.identifier + char });
        },
      },
    });
    for (let i = 0; i < 4; i++) {
      await worker.runOnce();
      fixture.ports.time.advance(5000);
    }
    expect(attempts).toBe(1);
    expect(f.calls.length).toBe(0);
    expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)[0]).toMatchObject({
      attempts: 1,
      status: "exhausted",
      result: "failed",
    });
    expect(needsYouCount(store).counter.value).toBe(1);
    expect(needsYouCount(store).deliveryIssues).toHaveLength(1);
  } finally {
    store.close();
  }
});

test("INV-NOTIFY-001: a lost post result and restart pass the same C10 key to both helper calls", async () => {
  const fixture = observedFixture();
  const first = posterFixture();
  const second = posterFixture();
  let store = fixture.open();
  try {
    await enter(store, "question", "question_retry", "pending");
    const candidate = () => store.snapshot(["notification_candidates"]).records.map(readCandidate)[0];
    const key = candidate()?.key;
    if (!key) throw new Error("missing C10 key");
    expect(key).toMatch(/^item:attention_[A-Z0-9]+:pending:episode:1$/);
    await new NotificationWorker(store, {
      permission: fakePermission(),
      poster: {
        async post(content) {
          const result = await first.poster.post(content);
          // The helper succeeded but the worker is suspended past its lease.
          fixture.ports.time.jumpWall(16000);
          return result;
        },
      },
    }).runOnce();
    expect(candidate()?.status).toBe("claimed");
    store.close();
    store = fixture.open();
    await new NotificationWorker(store, { permission: fakePermission(), poster: second.poster }).runOnce();
    expect(candidate()).toMatchObject({ key, status: "posted", attempts: 2 });
    for (const run of [first, second]) {
      expect(run.posts()).toHaveLength(1);
      expect(run.posts()[0]?.argv.slice(1, 4)).toEqual(["post", "--id", key]);
    }
  } finally {
    store.close();
  }
});
