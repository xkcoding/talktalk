// C5's `openCommittedView(topics)` is `subscribe()` + `snapshot()` in one synchronous turn, dropping
// events with `seq <= snapshot.seq` (change core-store-extensions, design.md D6). Commits run their
// whole transaction synchronously, so none can fall between the two calls; a commit whose
// publication is still pending is already in the snapshot and its late events are filtered.
import { expect, test } from "bun:test";

import type { Store } from "./store.ts";
import { commitWrites, createTask, fakeStore } from "./testing/fixture.ts";
import type { ChangeEvent, Snapshot, StateRow, Writes } from "./types.ts";

const id = (n: number) => `task_${String(n).padStart(2, "0")}`;
const start = (n: number): Writes => ({
  changes: [{ op: "update", entity: "task", id: id(n), expectedVersion: 1, state: "running", decider: "rule:t" }],
});

function openCommittedView(store: Store, onEvent: (event: ChangeEvent) => void) {
  let cut = Number.POSITIVE_INFINITY;
  const raw: number[] = [];
  const close = store.subscribe(["tasks"], (event) => {
    raw.push(event.seq);
    if (event.seq > cut) onEvent(event);
  });
  const snapshot: Snapshot = store.snapshot(["tasks"]);
  cut = snapshot.seq;
  return { snapshot, raw, close };
}

function replay(snapshot: Snapshot, events: readonly ChangeEvent[]): StateRow[] {
  const rows = new Map(snapshot.rows.map((row) => [row.id, row]));
  for (const event of events) {
    if (event.kind === "row") rows.set(event.row.id, event.row);
    if (event.kind === "deleted") rows.delete(event.id);
  }
  return [...rows.values()].toSorted((a, b) => a.id.localeCompare(b.id));
}

test("a commit with publication still pending is in the snapshot; its late events are filtered out", async () => {
  const { store } = fakeStore();
  for (let n = 1; n <= 3; n += 1) await commitWrites(store, createTask(id(n)));
  const pending = commitWrites(store, createTask(id(4))); // committed; published after an await
  const events: ChangeEvent[] = [];
  const view = openCommittedView(store, (event) => events.push(event));
  expect(view.snapshot).toMatchObject({ seq: 4 });
  expect(view.snapshot.rows.map((row) => row.id)).toContain(id(4));
  await pending;
  await commitWrites(store, start(1));
  await commitWrites(store, {
    changes: [{ op: "delete", entity: "task", id: id(2), expectedVersion: 1, decider: "rule:t" }],
  });
  expect(view.raw).toEqual([4, 5, 6]);
  expect(events.map((event) => event.seq)).toEqual([5, 6]);
  expect(replay(view.snapshot, events)).toEqual([...store.snapshot(["tasks"]).rows]);
});

test("whichever commit the view opens after, snapshot plus filtered events equal the final state", async () => {
  for (let at = 0; at <= 6; at += 1) {
    const { store } = fakeStore(at + 1);
    for (let n = 1; n <= 3; n += 1) await commitWrites(store, createTask(id(n)));
    const writes = [createTask(id(4)), start(1), start(2), createTask(id(5)), start(3), start(4)];
    const inFlight: Promise<unknown>[] = [];
    const events: ChangeEvent[] = [];
    let view: ReturnType<typeof openCommittedView> | undefined;
    for (const [i, w] of writes.entries()) {
      if (i === at) view = openCommittedView(store, (event) => events.push(event));
      inFlight.push(commitWrites(store, w)); // not awaited: publication of earlier commits still pending
    }
    view ??= openCommittedView(store, (event) => events.push(event));
    await Promise.all(inFlight);
    const final = store.snapshot(["tasks"]);
    expect({ at, rows: replay(view.snapshot, events) }).toEqual({ at, rows: [...final.rows] });
    expect(new Set(events.map((event) => event.seq)).size).toBe(events.length);
    expect(events.every((event) => event.seq > view.snapshot.seq)).toBe(true);
  }
});
