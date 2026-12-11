import { expect, test } from "bun:test";

import { activeRecovery, recoveryFixture } from "./recovery-fixture.test.ts";

test("split exact secrets never enter message events or their serialized journal", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  for (const delta of ["synthetic-", "secret"]) {
    await h.receive({
      method: "item/agentMessage/delta",
      params: { threadId: "thread", turnId: "turn", itemId: "m", delta },
    });
    expect(JSON.stringify(h.events)).not.toContain("synthetic-");
  }
  await h.receive({
    method: "item/completed",
    params: { threadId: "thread", turnId: "turn", item: { id: "m", type: "agentMessage", text: "synthetic-secret" } },
  });
  expect(
    h.events
      .filter((e) => e.type === "message.delta")
      .map((e) => e.delta)
      .join(""),
  ).toBe("[redacted]");
});

test.each(["bytes", "streams"])("redaction %s limit records a gap without stopping the host", async (limit) => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  for (let i = 0; i < (limit === "bytes" ? 12 : 65); i++)
    await h.receive({
      method: "item/agentMessage/delta",
      params: {
        threadId: "thread",
        turnId: "turn",
        itemId: limit === "bytes" ? "large" : `message-${i}`,
        delta: limit === "bytes" ? "x".repeat(100_000) : "synthetic-",
      },
    });
  expect(h.transport.closed).toBe(false);
  expect(
    h.events.some(
      (event) => event.type === "session.error" && event.recoverable && event.detail.startsWith("message_gap_"),
    ),
  ).toBe(true);
  expect(JSON.stringify(h.events)).not.toContain("synthetic-");
  expect(h.order).not.toContain("host-stop");
});

test("live restore explicitly records the loss of held redaction text", async () => {
  const first = await recoveryFixture();
  await activeRecovery(first);
  await first.receive({
    method: "item/agentMessage/delta",
    params: { threadId: "thread", turnId: "turn", itemId: "message", delta: "synthetic-" },
  });
  const checkpoint = await first.session.checkpoint();
  expect(JSON.stringify(checkpoint)).not.toContain("synthetic-");
  const restored = await recoveryFixture(first.identity, first.store, false);
  expect(
    (
      await restored.session.restoreLive(checkpoint, {
        identity: first.identity,
        hostAlive: true,
        initialized: true,
        through: checkpoint.journal.offset,
        records: [],
      })
    ).ok,
  ).toBe(true);
  expect(restored.events).toContainEqual(
    expect.objectContaining({ type: "session.error", recoverable: true, detail: "message_gap_restore" }),
  );
});
