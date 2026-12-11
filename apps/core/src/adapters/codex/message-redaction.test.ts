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
