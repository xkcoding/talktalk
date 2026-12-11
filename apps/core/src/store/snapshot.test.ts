import { expect, test } from "bun:test";

import { runRecovery } from "./recovery.ts";
import { commitWrites, createTask, fakeStore } from "./testing/fixture.ts";
import type { ChangeEvent, Snapshot, StateRow } from "./types.ts";

const id = (n: number) => `task_${String(n).padStart(2, "0")}`;

test("INV-STORE-005: a snapshot taken while commit 41 is in progress reports seq 40, and change 41 is published after it", async () => {
  let snapshotMidCommit: Snapshot | undefined;
  let armed = false;
  const order: string[] = [];
  const opened = fakeStore(1, {
    hooks: {
      afterStatement: (_index, label) => {
        if (armed && label === "audit.insert") {
          snapshotMidCommit = opened.store.snapshot(["tasks"]);
          order.push(`snapshot@${snapshotMidCommit.seq}`);
        }
      },
    },
  });
  const { store } = opened;
  for (let n = 1; n <= 40; n += 1) await commitWrites(store, createTask(id(n)));
  store.subscribe(["tasks"], (event) => order.push(`change@${event.seq}`));
  armed = true;
  await commitWrites(store, createTask(id(41)));
  expect(snapshotMidCommit?.seq).toBe(40);
  expect(snapshotMidCommit?.rows.map((row) => row.id)).toEqual(Array.from({ length: 40 }, (_, i) => id(i + 1)));
  expect(order).toEqual(["snapshot@40", "change@41"]);
});

test("a client applying the snapshot and then live changes above its seq misses nothing and duplicates nothing", async () => {
  const { store } = fakeStore();
  for (let n = 1; n <= 5; n += 1) await commitWrites(store, createTask(id(n)));
  const buffered: ChangeEvent[] = [];
  store.subscribe(["tasks"], (event) => buffered.push(event));
  const snapshot = store.snapshot(["tasks"]);
  for (let n = 1; n <= 5; n += 1) {
    await commitWrites(store, {
      changes: [
        { op: "update", entity: "task", id: id(n), expectedVersion: 1, state: "running", decider: "rule:test.start" },
      ],
    });
  }
  await commitWrites(store, createTask(id(6)));
  const client = new Map<string, StateRow>(snapshot.rows.map((row) => [row.id, row]));
  const applied = buffered.filter((event) => event.seq > snapshot.seq);
  for (const event of applied) if (event.kind === "row") client.set(event.row.id, event.row);
  expect(applied.map((event) => event.seq)).toEqual([6, 7, 8, 9, 10, 11]);
  expect([...client.values()].toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([
    ...store.snapshot(["tasks"]).rows,
  ]);
});

test("after recovery a snapshot always reflects at least one audit row (seq >= 1)", async () => {
  const { store } = fakeStore();
  expect(store.snapshot(["tasks"]).seq).toBe(0);
  await runRecovery(store);
  expect(store.snapshot(["tasks"])).toMatchObject({ seq: 1, rows: [] });
});
