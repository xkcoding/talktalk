import { test, expect } from "bun:test";

import { query } from "../../../store/testing/fixture.ts";
import { apply, fixture, opened, origin } from "../testing/fixture.ts";
import { intake, REQUEST } from "./intake.ts";
test("INV-APPROVAL-001: join the earlier started item once, including on journal replay", async () => {
  const { store, path } = await fixture(),
    event = opened();
  const started = {
    ...event,
    type: "item.started" as const,
    source: { ...event.source, kind: "journal" as const, journalOffset: 1 },
    itemId: "item_41",
    turnId: "turn",
    detail: "git push origin change/X",
  };
  await apply(store, (ctx) => intake(ctx, started));
  await apply(store, (ctx) => intake(ctx, event));
  const before = store.snapshot([]).seq;
  await apply(store, (ctx) => intake(ctx, event));
  expect(store.snapshot([]).seq).toBe(before);
  expect(store.auditTrail(REQUEST, event.requestKey)).toHaveLength(1);
  expect(
    query(
      path,
      "SELECT json_extract(fields,'$.item.detail') AS detail,json_extract(fields,'$.threadId') AS thread FROM agent_requests",
    ),
  ).toEqual([{ detail: started.detail, thread: "thread" }]);
  store.close();
});
test("INV-APPROVAL-001: epochs and RPC id types are distinct, absent item contributes no detail", async () => {
  const { store, path } = await fixture();
  for (const event of [opened(), opened("41")]) await apply(store, (ctx) => intake(ctx, event));
  await apply(store, () => ({
    changes: [
      {
        op: "update",
        entity: "task",
        id: origin.taskId,
        expectedVersion: 1,
        fields: { connEpoch: 2 },
        decider: "agent",
      },
    ],
  }));
  await apply(store, (ctx) => intake(ctx, opened(41, { ...origin, connEpoch: 2 })));
  expect(query(path, "SELECT json_extract(fields,'$.item') AS item FROM agent_requests")).toEqual(
    Array.from({ length: 3 }, () => ({ item: null })),
  );
  store.close();
});

test("INV-DISPATCH-002: audit stale and foreign requests before intake", async () => {
  const { store, path } = await fixture();
  for (const event of [
    opened(1, { ...origin, generation: 2 }),
    opened(2, { ...origin, laneId: "lane_foreign" }),
    opened(3, { ...origin, attemptId: "attempt_old" }),
    opened(4, { ...origin, connEpoch: 2 }),
    { ...opened(5), requestKey: opened(6).requestKey },
  ]) {
    await apply(store, (ctx) => intake(ctx, event));
  }
  expect(store.auditTrail("relay", origin.taskId).map((a) => a.reason)).toEqual(Array(5).fill("stale_origin"));
  expect(query(path, "SELECT id FROM agent_requests")).toEqual([]);
  store.close();
});
