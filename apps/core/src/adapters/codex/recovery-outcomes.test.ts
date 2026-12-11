import { expect, test } from "bun:test";

import { activeRecovery, approvalContext, recoveryFixture } from "./recovery-fixture.test.ts";

test("definitive completion supersedes interruption without pretending command processes stopped", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const entry = h.book.snapshot().requests[0]!;
  await h.session.respond(
    { kind: "decision", requestKey: entry.requestKey, decision: "accept" },
    approvalContext(h.identity, entry.requestKey),
  );
  await h.receive({ method: "serverRequest/resolved", params: { threadId: "thread", requestId: 0 } });
  await h.receive({
    method: "turn/completed",
    params: { threadId: "thread", turn: { id: "turn", status: "interrupted" } },
  });
  expect(h.lifecycle.commandsRunning()).toBe(true);
  expect(h.session.snapshot().openItems).toEqual([]);
  expect(h.book.lookup(entry.requestKey)?.itemStatus).toBe("interrupted");
  await h.receive({
    method: "item/completed",
    params: { threadId: "thread", turnId: "turn", item: { id: "item", type: "commandExecution", status: "completed" } },
  });
  expect(h.book.lookup(entry.requestKey)?.itemStatus).toBe("completed");
  expect(h.lifecycle.commandsRunning()).toBe(false);
  expect(h.transport.closed).toBe(false);
  expect(h.events.filter((e) => e.type === "item.completed")).toHaveLength(1);
});
