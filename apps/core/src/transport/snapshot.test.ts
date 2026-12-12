import { expect, test } from "bun:test";

import type { ChangeEvent } from "../store/types.ts";
import { openCommittedView } from "./snapshot.ts";
import { transportStore } from "./testing/store.ts";

test("INV-TRANSPORT-003 commit during snapshot projection is buffered after its immutable cut", async () => {
  const h = transportStore();
  const first = h.ports.ids.id("task"),
    second = h.ports.ids.id("task");
  await h.commit(h.insert(first));
  let during: Promise<unknown> | undefined;
  const stream = h.stream({
    ...h.projected,
    rows(snapshot) {
      during = h.commit({
        changes: [
          ...(h.insert(second).changes ?? []),
          { op: "delete", entity: "task", id: first, expectedVersion: 1, decider: "rule:fixture" },
        ],
      });
      return h.projected.rows(snapshot);
    },
  });
  stream.start();
  await during;
  expect(h.received.map((f) => f.type)).toEqual(["snapshot", "changed", "changed"]);
  expect(h.received[0]).toMatchObject({ seq: 1, rows: [{ id: first }] });
  expect([...h.client.rows.values()]).toEqual([...h.expected()]);
  expect(h.client.rows.size).toBe(1);
  stream.close();
  h.store.close();
});

test("rollback at the cut emits nothing and unrelated audit sequence gaps are accepted", async () => {
  const h = transportStore();
  const id = h.ports.ids.id("task");
  await h.commit(h.insert(id));
  const stream = h.stream();
  stream.start();
  const rollback = await h.commit({
    changes: [
      {
        op: "update",
        entity: "task",
        id,
        expectedVersion: 50,
        fields: { title: "rolled back" },
        decider: "rule:fixture",
      },
    ],
  });
  expect(rollback.ok).toBe(false);
  expect(h.received).toHaveLength(1);
  await h.commit({ audit: [{ entity: "other", id: "gap", decider: "rule:fixture" }] });
  await h.commit({
    changes: [
      { op: "update", entity: "task", id, expectedVersion: 1, fields: { title: "committed" }, decider: "rule:fixture" },
    ],
  });
  expect(h.received.at(-1)).toMatchObject({ type: "changed", seq: 3, row: { title: "committed" } });
  expect([...h.client.rows.values()]).toEqual([...h.expected()]);
  stream.close();
  h.store.close();
});

test("same-seq derived rows are distinct; identical logical changes are deduplicated", async () => {
  const h = transportStore();
  const a = h.ports.ids.id("task"),
    b = h.ports.ids.id("task");
  await h.commit(h.insert(a));
  await h.commit(h.insert(b));
  const stream = h.stream({
    ...h.projected,
    changes(event) {
      if (event.kind !== "row") return h.projected.changes(event);
      const rows = h.projected.changes(event);
      const first = rows[0];
      if (first?.row?.entity !== "task") throw new Error("missing fixture row");
      return [first, { ...first, id: b, row: { ...first.row, id: b } }, first];
    },
  });
  stream.start();
  await h.commit({
    changes: [
      {
        op: "update",
        entity: "task",
        id: a,
        expectedVersion: 1,
        fields: { title: "derived" },
        decider: "rule:fixture",
      },
    ],
  });
  expect(h.received.filter((f) => f.type === "changed")).toHaveLength(2);
  expect([...h.client.rows.values()].map((r) => ("title" in r ? r.title : ""))).toEqual(["derived", "derived"]);
  stream.close();
  h.store.close();
});

test("view opened during publication contains that commit and filters its remaining events", async () => {
  const h = transportStore();
  const events: ChangeEvent[] = [];
  let view: ReturnType<typeof openCommittedView> | undefined;
  h.store.subscribe(["tasks"], () => {
    view ??= openCommittedView(h.store, ["tasks"], (e) => events.push(e));
  });
  await h.commit({ changes: [...(h.insert().changes ?? []), ...(h.insert().changes ?? [])] });
  expect(view?.snapshot.rows).toHaveLength(2);
  expect(events).toEqual([]);
  await h.commit(h.insert());
  expect(events).toHaveLength(1);
  view?.close();
  h.store.close();
});

test("snapshot failure releases subscription and untrusted projections never leave the core", async () => {
  const h = transportStore();
  await h.commit(h.insert());
  const stream = h.stream({
    ...h.projected,
    rows: () => {
      throw new Error("private fixture");
    },
  });
  stream.start();
  await h.commit(h.insert());
  expect(h.received).toHaveLength(1);
  expect(h.received[0]).toMatchObject({ type: "error", fatal: true, error: { details: { resnapshotRequired: true } } });
  expect(JSON.stringify(h.received)).not.toContain("private fixture");
  h.store.close();
});
