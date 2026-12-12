import { expect, test } from "bun:test";

import * as fc from "fast-check";

import { Redactor } from "../secrets/redaction.ts";
import { notificationContent } from "./content.ts";
import { raiseItem } from "./dedupe.ts";
import { readItem } from "./records.ts";
import { attentionFixture, questionFixture } from "./testing/fixture.ts";

test("INV-NOTIFY-002 INV-NOTIFY-006: 100 randomized secret-bearing questions are redacted in storage and never copied to notifications", async () => {
  const fixture = attentionFixture({ volatileForTests: true });
  const store = fixture.open();
  const redactor = new Redactor();
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1000, max: 999999 }), async (n) => {
      const secret = `synthetic-secret-${n}`;
      const text = `agent prose ${n}; Authorization: Bearer ${secret}`;
      const item = questionFixture(fixture.ports);
      const raised = await store.commit(
        { commandId: fixture.ports.ids.id("cmd"), name: "test.raise", args: {}, actor: "code:test" },
        (ctx) => {
          const result = raiseItem(ctx, { ...item, dedupeKey: item.id, context: { ...item.context, text } }, redactor);
          return { result: result.item.id, ...result.writes };
        },
      );
      expect(raised.ok).toBe(true);
      const row = store.snapshot(["attention"]).records.find((entry) => entry.id === item.id);
      if (!row) throw new Error("missing stored item");
      expect(readItem(row).context.text).not.toContain(secret);
      const content = notificationContent(
        { entity: "question", id: item.id, state: "pending", displayName: text },
        redactor,
      );
      expect(content.title).not.toContain(secret);
      expect(content.title).not.toContain(`agent prose ${n}`);
      expect(content.body).not.toContain(`agent prose ${n}`);
      expect(content.body).toContain("打开躬行");
    }),
    { seed: 105, numRuns: 100 },
  );
  store.close();
});
