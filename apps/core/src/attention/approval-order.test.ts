import { expect, test } from "bun:test";

import { answerAttention } from "./answer.ts";
import { readCandidate } from "./candidate-records.ts";
import { NotificationWorker } from "./candidate.ts";
import { FakeNotificationPoster } from "./poster.ts";
import { readItem } from "./records.ts";
import { ShellPresence } from "./suppress.ts";
import { move } from "./testing/observed.ts";
import { fakePermission } from "./testing/permission.ts";
import { fakeResolver } from "./testing/resolver.ts";
import { orders, sharedRequest } from "./testing/shared-request.ts";

test.each(orders)("INV-ATTN-004: %s approval owns cross-commit answer and delivery failure", async (order) => {
  const { store, approvalId, firstId } = await sharedRequest(order);
  const item = store.snapshot(["attention"]).records.map(readItem)[0];
  if (!item) throw new Error("missing item");
  expect(
    await answerAttention(
      store,
      store.ports.ids.id("cmd"),
      "owner",
      { attentionId: item.id, answer: { optionId: "allow_once" } },
      { approval: fakeResolver },
    ),
  ).toMatchObject({ ok: true });
  expect(store.snapshot(["attention"]).records.map(readItem)).toMatchObject([
    { id: firstId, subject: { entity: "approval", id: approvalId }, state: "answered", displayState: "sending" },
  ]);
  expect(await move(store, "approval", approvalId, "delivery_failed", "agent_disconnected")).toMatchObject({
    ok: true,
  });
  expect(store.snapshot(["attention"]).records.map(readItem)).toMatchObject([
    { id: firstId, state: "open", displayState: "delivery_failed" },
  ]);
  store.close();
});

test.each(orders)("INV-ATTN-003: %s external sending and failure follow the same request", async (order) => {
  const { store, approvalId, firstId } = await sharedRequest(order);
  expect(await move(store, "approval", approvalId, "sending", undefined, {}, "owner")).toMatchObject({ ok: true });
  expect(store.snapshot(["attention"]).records.map(readItem)).toMatchObject([
    { id: firstId, state: "answered", displayState: "sending" },
  ]);
  expect(await move(store, "approval", approvalId, "delivery_failed", "agent_disconnected")).toMatchObject({
    ok: true,
  });
  expect(store.snapshot(["attention"]).records.map(readItem)).toMatchObject([
    { id: firstId, state: "open", displayState: "delivery_failed" },
  ]);
  store.close();
});

test.each(orders)("INV-NOTIFY-004: %s suppresses with both task and approval subject ids", async (order) => {
  const { store, ports, firstId, taskId, approvalId } = await sharedRequest(order);
  if (!firstId) throw new Error("missing item");
  const presence = new ShellPresence(() => ports.clock.wallMs()),
    poster = new FakeNotificationPoster();
  presence.connected("shell");
  presence.presence("shell", {
    type: "presence",
    focused: true,
    visible: [
      { entity: "task", id: taskId },
      { entity: "approval", id: approvalId },
    ],
  });
  const worker = new NotificationWorker(store, {
    poster,
    permission: fakePermission(),
    suppress: (candidate) => presence.isVisible(candidate),
  });
  await worker.runOnce();
  await worker.runOnce();
  expect(poster.calls).toHaveLength(0);
  expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)).toMatchObject([
    { status: "suppressed" },
  ]);
  expect(store.snapshot(["notification_candidates"]).records).toHaveLength(1);
  store.close();
});

test("INV-NOTIFY-005: task-first pending candidate expires with the explicit approval", async () => {
  const { store, approvalId } = await sharedRequest("task-first");
  expect(await move(store, "approval", approvalId, "sending", undefined, {}, "owner")).toMatchObject({ ok: true });
  const poster = new FakeNotificationPoster();
  await new NotificationWorker(store, { poster, permission: fakePermission() }).runOnce();
  expect(poster.calls).toHaveLength(0);
  expect(store.snapshot(["notification_candidates"]).records.map(readCandidate)).toMatchObject([{ status: "expired" }]);
  store.close();
});
