import { test, expect } from "bun:test";

import { readCandidate } from "../../../attention/candidate-records.ts";
import { readItem } from "../../../attention/records.ts";
import { ask, effects, entryFor } from "../testing/actions.ts";
import { apply, fixture, opened, origin } from "../testing/fixture.ts";
test("INV-APPROVAL-001: owner push item, deadline and notification commit together, replay does nothing", async () => {
  const h = await fixture(),
    s = h.store;
  await apply(s, () => ({
    changes: [
      {
        op: "update",
        entity: "task",
        id: origin.taskId,
        expectedVersion: 1,
        fields: { approvalTtlMs: 35000 },
        decider: "owner",
      },
    ],
  }));
  const receipt = await ask(s);
  await ask(s);
  const item = s.snapshot(["attention"]).records.map(readItem);
  expect(item).toMatchObject([
    {
      dedupeKey: "approval:" + opened().requestKey,
      context: { agent: "Codex", lane: origin.laneId, changeId: "sample", text: expect.stringContaining("push") },
    },
  ]);
  expect(s.snapshot(["tasks"]).rows[0]?.state).toBe("waiting_approval");
  expect(s.snapshot(["approvals"]).rows).toMatchObject([
    { state: "pending", fields: { deadline: h.ports.clock.wallMs() + 35000 } },
  ]);
  expect(s.snapshot(["notification_candidates"]).records.map(readCandidate)).toMatchObject([
    { status: "pending", id: item[0]?.subject.id },
  ]);
  expect(s.snapshot([]).seq).toBe(receipt.seq);
  expect(effects(h)).toHaveLength(0);
  s.close();
});
test("INV-AUTHZ-001: tier 3 owner card has no task grant and unavailable accept leaves Deny only", async () => {
  const { store } = await fixture();
  await ask(store, "cat .env");
  await ask(store, "git push", { ...opened(2), availableDecisions: ["decline", "cancel"] });
  const items = store.snapshot(["attention"]).records.map(readItem);
  expect(store.snapshot(["approvals"]).rows.some((r) => r.fields["tier"] === 3)).toBe(true);
  expect(items.map((i) => i.options.map((opt) => opt.id))).toContainEqual(["allow_once", "deny"]);
  expect(items).toContainEqual(
    expect.objectContaining({
      options: [{ id: "deny", label: "拒绝" }],
      context: expect.objectContaining({ text: expect.stringContaining("仅支持拒绝") }),
    }),
  );
  store.close();
});
test("INV-APPROVAL-001: owner grant preview includes exact destination", async () => {
  const { store } = await fixture(),
    event = opened();
  const entry = entryFor(event, "", {
    request: {
      command: "curl -sS https://api.example.com/health",
      network: { host: "api.example.com", protocol: "https" },
      cwd: "/wt/repo.worktrees/change-g1",
    },
    problems: [],
    redacted: false,
  });
  await ask(store, "", event, { ...entry, network: true });
  expect(store.snapshot(["approvals"]).rows[0]?.fields).toMatchObject({
    tier: 2,
    offers: ["allow_once", "allow_for_task", "deny"],
    grantPreview: expect.stringContaining("api.example.com"),
  });
  store.close();
});
