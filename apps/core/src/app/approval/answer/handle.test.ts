import { test, expect } from "bun:test";

import { ask, effects } from "../testing/actions.ts";
import { apply, fixture, origin, opened } from "../testing/fixture.ts";
import { choose, items, network } from "../testing/owner.ts";
test("INV-APPROVAL-002: only owner can answer once on this attempt", async () => {
  const h = await fixture(),
    s = h.store;
  await ask(s);
  expect(await choose(s, "deny", opened().requestKey, "lane")).toMatchObject({
    ok: false,
    error: { code: "not_permitted" },
  });
  expect(await choose(s)).toMatchObject({ ok: true });
  expect(await choose(s)).toMatchObject({ ok: false, error: { code: "stale_origin" } });
  expect(effects(h)).toMatchObject([
    {
      serialKey: "attempt:" + origin.attemptId,
      payload: {
        conditions: {
          controlVersion: 1,
          attemptGeneration: 1,
          mandateVersion: 1,
          approvalState: "sending",
          requestKey: opened().requestKey,
        },
        answer: { decision: "decline" },
      },
    },
  ]);
  expect(items(s)).toMatchObject([{ displayState: "sending", state: "answered" }]);
  s.close();
});
test("INV-APPROVAL-002: ended attempt supersedes stale approval and item without writing", async () => {
  const h = await fixture(),
    s = h.store;
  await ask(s);
  await apply(s, () => ({
    changes: [
      { op: "update", entity: "task", id: origin.taskId, expectedVersion: 2, state: "cancelled", decider: "owner" },
    ],
  }));
  expect(await choose(s)).toMatchObject({ ok: false, error: { code: "stale_origin" } });
  expect(s.snapshot(["approvals"]).rows).toMatchObject([{ state: "superseded", reason: "task_ended" }]);
  expect(items(s)).toMatchObject([{ state: "superseded" }]);
  expect(effects(h)).toHaveLength(0);
  s.close();
});
test("INV-APPROVAL-002: Allow for task commits exact grant with new mandate send fence", async () => {
  const h = await fixture(),
    s = h.store;
  await network(s);
  expect(await choose(s, "allow_for_task")).toMatchObject({ ok: true });
  expect(s.snapshot(["tasks"]).rows[0]?.fields["mandate"]).toMatchObject({
    version: 2,
    grants: [{ matcher: { type: "network", host: "api.example.com", port: 443, method: "GET" } }],
  });
  expect(effects(h)).toMatchObject([
    { payload: { conditions: { mandateVersion: 2 }, answer: { decision: "accept" } } },
  ]);
  s.close();
});
