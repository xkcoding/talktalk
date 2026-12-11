import { expect, test } from "bun:test";

import { itemKey, itemUpdate, raiseItem } from "./dedupe.ts";
import { reduceItem } from "./item.ts";
import { ITEM_KIND, readItem } from "./records.ts";
import { attentionFixture, questionFixture } from "./testing/fixture.ts";

test("INV-ATTN-002: raced commands, replay and restart yield one open item; re-ask links the previous answer", async () => {
  const fixture = attentionFixture();
  let store = fixture.open();
  const item = questionFixture(fixture.ports);
  const commands = [1, 2].map(() => ({
    commandId: fixture.ports.ids.id("cmd"),
    name: "raise",
    args: {},
    actor: "code:test",
  }));
  const raise = (command: (typeof commands)[number]) =>
    store.commit(command, (ctx) => {
      const raised = raiseItem(ctx, { ...item, id: ctx.newId("attention") });
      return { result: raised.item.id, ...raised.writes };
    });
  const results = await Promise.all(commands.map(raise));
  expect(results.every((result) => result.ok)).toBe(true);
  expect(results[0]).toMatchObject({ value: results[1]?.ok ? results[1].value : null });
  const first = commands[0];
  if (!first) throw new Error("missing command");
  expect(await raise(first)).toMatchObject({ duplicate: true });
  store.close();
  store = fixture.open();
  expect(store.snapshot(["attention"]).records).toHaveLength(1);
  await store.commit({ commandId: fixture.ports.ids.id("cmd"), name: "answer", args: {}, actor: "owner" }, (ctx) => {
    const row = ctx.records(ITEM_KIND)[0];
    if (!row) throw new Error("missing item");
    return { result: null, records: [itemUpdate(row, reduceItem(readItem(row), { type: "answer", at: ctx.at }))] };
  });
  const next = await raise({ ...first, commandId: fixture.ports.ids.id("cmd") });
  expect(next.ok).toBe(true);
  const items = store.snapshot(["attention"]).records.map(readItem);
  expect(items.filter((entry) => entry.state === "open")).toHaveLength(1);
  expect(items.find((entry) => entry.state === "open")?.previousItemId).toBe(
    items.find((entry) => entry.state === "answered")?.id,
  );
  store.close();
});

test("INV-ATTN-002: normalized questions dedupe within an attempt, never across lanes", () => {
  const { ports } = attentionFixture();
  const first = questionFixture(ports),
    second = questionFixture(ports);
  expect(itemKey(first, "  héllo\n world ")).toBe(itemKey(first, "he\u0301llo world"));
  expect(itemKey(first, "same")).not.toBe(itemKey(second, "same"));
});
