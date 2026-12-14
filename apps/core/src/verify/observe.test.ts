import { test, expect } from "bun:test";

import { readCandidate } from "../attention/candidate-records.ts";
import { readItem } from "../attention/records.ts";
import { observePullRequests } from "./observe.ts";
import { awaitingMerge } from "./pr-fixture.ts";

test.each([true, false])("green or no checks notify once on timer and refresh %j", async (hasChecks) => {
  const checks = hasChecks ? [{ conclusion: "SUCCESS" }] : [];
  const { store, id, tip, ports, read } = await awaitingMerge();
  let calls = 0;
  const monitor = observePullRequests(
    store,
    () => async () => {
      calls++;
      return JSON.stringify({
        state: "OPEN",
        headRefOid: tip,
        mergeCommit: null,
        statusCheckRollup: calls === 1 ? [{ state: "PENDING" }] : checks,
      });
    },
    () => {
      throw Error();
    },
    100,
  );
  try {
    ports.time.advance(100);
    await monitor.idle();
    expect(calls).toBe(1);
    await monitor.refresh(id);
    await monitor.refresh(id);
    expect(read().a.state).toBe("awaiting_merge");
    expect(
      store
        .snapshot(["notification_candidates"])
        .records.map(readCandidate)
        .filter((n) => n.state === "awaiting_merge"),
    ).toHaveLength(1);
    expect(
      store
        .snapshot(["attention"])
        .records.map(readItem)
        .filter((i) => i.kind === "merge" && i.state === "open"),
    ).toHaveLength(1);
    const events = store.auditTrail("task", id).filter((row) => row.reason === "pr.observed");
    expect(events).toHaveLength(2);
    expect(events[1]?.refs?.["key"]).toContain(checks.length ? ":green:" : ":none:");
  } finally {
    monitor.stop();
    store.close();
  }
});
test("closed unmerged keeps worktree", async () => {
  const { store, id, tip, read } = await awaitingMerge();
  const monitor = observePullRequests(
    store,
    () => async () => JSON.stringify({ state: "CLOSED", headRefOid: tip, mergeCommit: null, statusCheckRollup: [] }),
    () => {
      throw Error();
    },
  );
  try {
    await monitor.refresh(id);
    expect(read().a).toMatchObject({ state: "failed", reason: "pr_closed" });
    expect(store.outbox.rows().some((r) => r.type === "dispatch.discard")).toBe(false);
  } finally {
    monitor.stop();
    store.close();
  }
});
