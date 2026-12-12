import { expect, test } from "bun:test";

import { count } from "../store/testing/fixture.ts";
import { answerAttention } from "./answer.ts";
import { readItem } from "./records.ts";
import { enter, move, observedFixture, originFields } from "./testing/observed.ts";
import { fakeResolver } from "./testing/resolver.ts";

test.each(["approval", "question"] as const)(
  "INV-ATTN-004: %s validates options, receipts duplicates, resolves races once and reopens on delivery failure",
  async (entity) => {
    const store = observedFixture().open();
    await enter(store, entity, `${entity}_test`, "pending");
    const row = store.snapshot(["attention"]).records[0];
    if (!row) throw new Error("missing item");
    const item = readItem(row);
    const args = { attentionId: item.id, answer: { optionId: entity === "approval" ? "allow_once" : "yes" } };
    const resolvers = { approval: fakeResolver, question: fakeResolver };
    expect(
      await answerAttention(
        store,
        store.ports.ids.id("cmd"),
        "owner",
        { ...args, answer: { optionId: "unknown" } },
        resolvers,
      ),
    ).toMatchObject({ ok: false, error: { code: "invalid_args" } });
    const commandId = store.ports.ids.id("cmd");
    const results = await Promise.all([
      answerAttention(store, commandId, "owner", args, resolvers),
      answerAttention(store, store.ports.ids.id("cmd"), "owner", args, resolvers),
    ]);
    expect(results.map((result) => result.ok)).toEqual([true, false]);
    expect(results[1]).toMatchObject({ error: { code: "stale_origin" } });
    expect(await answerAttention(store, commandId, "owner", args, resolvers)).toMatchObject({
      ok: true,
      duplicate: true,
      receipt: results[0]?.receipt,
    });
    expect(count(store.path, "outbox")).toBe(1);
    expect(store.snapshot(["attention"]).records.map(readItem)[0]?.state).toBe("answered");
    await move(store, entity, `${entity}_test`, "delivery_failed", "agent_disconnected");
    expect(store.snapshot(["attention"]).records.map(readItem)[0]).toMatchObject({ id: item.id, state: "open" });
    store.close();
  },
);

test.each(["generation", "requestKey", "cleared", "missing_resolver", "throwing_resolver"])(
  "INV-ATTN-004: %s supersedes without enqueueing",
  async (field) => {
    const store = observedFixture().open();
    const fields = originFields(store);
    await enter(store, "question", "question_stale", "pending", fields);
    const row = store.snapshot(["attention"]).records[0];
    if (!row) throw new Error("missing item");
    const item = readItem(row);
    await move(
      store,
      "question",
      "question_stale",
      "pending",
      undefined,
      field === "generation"
        ? { generation: 2 }
        : field === "requestKey"
          ? { requestKey: "new-epoch" }
          : field === "cleared"
            ? { cleared: true }
            : {},
    );
    const resolver =
      field === "throwing_resolver"
        ? {
            ...fakeResolver,
            isCurrent: () => {
              throw new Error("unavailable");
            },
          }
        : fakeResolver;
    const result = await answerAttention(
      store,
      store.ports.ids.id("cmd"),
      "owner",
      { attentionId: item.id, answer: { text: "Proceed" } },
      field === "missing_resolver" ? {} : { question: resolver },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "stale_origin" } });
    expect(count(store.path, "outbox")).toBe(0);
    expect(store.snapshot(["attention"]).records.map(readItem)[0]?.state).toBe("superseded");
    expect(store.auditTrail("question", "question_stale").some((entry) => entry.to === "sending")).toBe(false);
    store.close();
  },
);
