import { expect, spyOn, test } from "bun:test";

import type { Change } from "../store/types.ts";
import { answerAttention } from "./answer.ts";
import { readCandidate } from "./candidate-records.ts";
import { NotificationWorker } from "./candidate.ts";
import { needsYouCount, subscribeNeedsYou } from "./count.ts";
import { FakeNotificationPoster } from "./poster.ts";
import { readItem } from "./records.ts";
import { enter, move, observedFixture, originFields } from "./testing/observed.ts";
import { fakePermission } from "./testing/permission.ts";
import { fakeResolver } from "./testing/resolver.ts";

test("INV-ATTN-001 INV-ATTN-003: Slice 1 owner learns approval, question, review and merge without progress asks", async () => {
  const fixture = observedFixture(),
    store = fixture.open(),
    poster = new FakeNotificationPoster();
  const worker = new NotificationWorker(store, { poster, permission: fakePermission() });
  const noticed: string[] = [],
    counts: number[] = [];
  const unsubscribe = subscribeNeedsYou(store, ({ items, counter }) => {
    counts.push(counter.value);
    for (const item of items.filter((entry) => entry.state === "open")) noticed.push(item.kind);
  });
  const committed = spyOn(store, "commit");
  const ownerPolls = () =>
    committed.mock.calls.filter(
      ([command]) => command.actor === "owner" && ["task.progress", "chat.ask_progress"].includes(command.name),
    );
  const stop = store.subscribe(["approvals", "questions", "tasks"], (event) => {
    if (event.kind !== "row") return;
    // Notifications/items are already visible when the origin event is delivered.
    if (["pending", "awaiting_review", "awaiting_merge"].includes(event.row.state)) {
      expect(needsYouCount(store).counter.value).toBe(1);
      expect(
        store
          .snapshot(["notification_candidates"])
          .records.map(readCandidate)
          .some((c) => c.id === event.row.id && c.state === event.row.state),
      ).toBe(true);
    }
  });
  for (const entity of ["approval", "question"] as const) {
    fixture.ports.time.advance(1);
    expect((await enter(store, entity, `${entity}_journey`, "pending")).ok).toBe(true);
    await worker.runOnce();
    const item = needsYouCount(store).items.find((entry) => entry.state === "open");
    if (!item) throw new Error("missing journey item");
    expect(
      (
        await answerAttention(
          store,
          store.ports.ids.id("cmd"),
          "owner",
          {
            attentionId: item.id,
            answer: { optionId: entity === "approval" ? "allow_once" : "yes" },
          },
          { approval: fakeResolver, question: fakeResolver },
        )
      ).ok,
    ).toBe(true);
    expect(
      (await move(store, entity, `${entity}_journey`, entity === "approval" ? "allowed_once" : "answered")).ok,
    ).toBe(true);
  }
  const taskId = store.ports.ids.id("task");
  expect((await enter(store, "task", taskId, "awaiting_review")).ok).toBe(true);
  await worker.runOnce();
  fixture.ports.time.advance(1);
  expect((await move(store, "task", taskId, "finalizing", undefined, {}, "owner")).ok).toBe(true);
  // CI is already green on entry; field-observer.test.ts covers first-green delivery.
  expect(await move(store, "task", taskId, "awaiting_merge", undefined, {}, "owner")).toMatchObject({ ok: true });
  await worker.runOnce();
  expect((await move(store, "task", taskId, "finalizing", undefined, {}, "owner")).ok).toBe(true);
  expect((await move(store, "task", taskId, "done", undefined, {}, "owner")).ok).toBe(true);
  await worker.runOnce();
  expect(new Set(noticed)).toEqual(new Set(["approval", "question", "review", "merge"]));
  expect(counts.at(-1)).toBe(0);
  expect(poster.calls).toHaveLength(5);
  expect(new Set(poster.calls.map((call) => call.identifier)).size).toBe(5);
  expect(ownerPolls()).toHaveLength(0);
  expect(store.snapshot(["notification_candidates"]).records).toHaveLength(5);
  expect(needsYouCount(store).items).toHaveLength(4);
  expect(needsYouCount(store).items.every((item) => item.state === "answered")).toBe(true);
  // Negative control: a real owner progress command must be visible to the metric.
  await store.commit({ commandId: store.ports.ids.id("cmd"), name: "task.progress", actor: "owner", args: {} }, () => ({
    result: null,
  }));
  expect(ownerPolls()).toHaveLength(1);
  committed.mockRestore();
  unsubscribe();
  stop();
  store.close();
});

test.each([false, true])(
  "INV-ATTN-002: a task and its approval in one write set share one item (reverse=%s)",
  async (reverse) => {
    const store = observedFixture().open();
    const taskId = store.ports.ids.id("task"),
      approvalId = store.ports.ids.id("approval");
    const fields = { ...originFields(store), taskId };
    const changes = [
      {
        op: "insert" as const,
        entity: "task" as const,
        id: taskId,
        state: "waiting_approval",
        fields,
        decider: "code:test",
      },
      {
        op: "insert" as const,
        entity: "approval" as const,
        id: approvalId,
        state: "pending",
        fields,
        decider: "code:test",
      },
    ];
    const result = await store.commit(
      { commandId: store.ports.ids.id("cmd"), name: "test.pair", actor: "code:test", args: {} },
      () => ({ result: null, changes: reverse ? changes.toReversed() : changes }),
    );
    expect(result).toMatchObject({ ok: true });
    expect(store.snapshot(["attention"]).records.map(readItem)).toMatchObject([
      { kind: "approval", subject: { entity: "approval", id: approvalId }, state: "open" },
    ]);
    expect(store.snapshot(["notification_candidates"]).records).toHaveLength(1);
    const poster = new FakeNotificationPoster();
    const worker = new NotificationWorker(store, { poster, permission: fakePermission() });
    for (let claim = 0; claim < 3; claim += 1) {
      await worker.runOnce();
      /* Drain every eligible candidate. */
    }
    expect(poster.calls).toHaveLength(1);
    store.close();
  },
);

test.each([false, true])("INV-ATTN-002: clear and re-ask opens the linked successor (reverse=%s)", async (reverse) => {
  const store = observedFixture().open(),
    fields = originFields(store);
  await enter(store, "question", "question_old", "pending", fields);
  const previous = store.snapshot(["attention"]).records.map(readItem)[0];
  const result = await store.commit(
    { commandId: store.ports.ids.id("cmd"), name: "test.reask", actor: "code:test", args: {} },
    (ctx) => {
      const changes: Change[] = [
        {
          op: "update",
          entity: "question",
          id: "question_old",
          expectedVersion: ctx.get("question", "question_old")?.version ?? 0,
          state: "superseded",
          reason: "cleared",
          decider: "code:test",
        },
        { op: "insert", entity: "question", id: "question_new", state: "pending", fields, decider: "code:test" },
      ];
      return { result: null, changes: reverse ? changes.toReversed() : changes };
    },
  );
  expect(result).toMatchObject({ ok: true });
  expect(needsYouCount(store).items.filter((item) => item.state === "open")).toMatchObject([
    { subject: { id: "question_new" }, previousItemId: previous?.id },
  ]);
  store.close();
});

test("INV-NOTIFY-001: a later approval mirror reuses the existing item candidate", async () => {
  const store = observedFixture().open(),
    poster = new FakeNotificationPoster();
  const taskId = store.ports.ids.id("task"),
    fields = { ...originFields(store), taskId };
  await enter(store, "task", taskId, "waiting_approval", fields);
  const worker = new NotificationWorker(store, { poster, permission: fakePermission() });
  await worker.runOnce();
  await enter(store, "approval", store.ports.ids.id("approval"), "pending", fields);
  await worker.runOnce();
  expect(store.snapshot(["attention"]).records).toHaveLength(1);
  expect(store.snapshot(["notification_candidates"]).records).toHaveLength(1);
  expect(poster.calls).toHaveLength(1);
  store.close();
});
