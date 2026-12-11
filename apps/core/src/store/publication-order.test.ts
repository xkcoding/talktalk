// Publication follows commit order (audit seq) even when one command retried after SQLITE_BUSY and
// another committed right behind it; the protocol client store, which drops a lower seq after a
// higher one, must end with every committed row.
import { expect, test } from "bun:test";

import { CoreFrame, SubscriptionStore } from "@talktalk/protocol";

import { drive } from "../kernel/fakes.ts";
import { sqliteError } from "./testing/busy.ts";
import { commitWrites, fakeStore } from "./testing/fixture.ts";
import type { ChangeEvent, StateRow, Writes } from "./types.ts";

function wireRow(row: StateRow, ids: { repo: string; agent: string; attempt: string }) {
  return {
    entity: "task",
    id: row.id,
    version: row.version,
    asOf: row.asOf,
    state: row.state,
    since: row.since,
    kind: "change",
    repoId: ids.repo,
    title: row.id,
    instanceId: ids.agent,
    attemptId: ids.attempt,
    generation: 1,
    fixRounds: { used: 0, max: 2 },
    coverageGaps: [],
    reviewItemsOpen: 0,
  };
}

function decodeChanged(frame: Record<string, unknown>) {
  const decoded = CoreFrame.decode(frame);
  if (!decoded.ok || decoded.value.type !== "changed") throw new Error("frame does not decode");
  return decoded.value;
}

const insert = (id: string): Writes => ({
  changes: [{ op: "insert", entity: "task", id, state: "queued", decider: "rule:test.create" }],
});

test("a busy-retried commit is published before the command that committed after it; the client keeps both rows", async () => {
  let busyNext = false;
  let startBehind: (() => void) | undefined;
  const { store, ports } = fakeStore(1, {
    hooks: {
      beforeBegin: (attempt) => {
        if (busyNext && attempt === 1) {
          busyNext = false;
          throw sqliteError("SQLITE_BUSY", "database is locked");
        }
      },
      // A second command arrives right after the retried command's COMMIT, before its publication.
      beforeCommit: () => {
        const start = startBehind;
        startBehind = undefined;
        if (start !== undefined) queueMicrotask(start);
      },
    },
  });
  const ids = { repo: ports.ids.id("repo"), agent: ports.ids.id("agent"), attempt: ports.ids.id("attempt") };
  const [a, b] = [ports.ids.id("task"), ports.ids.id("task")];
  await commitWrites(store, { audit: [{ entity: "test", id: "seed", decider: "rule:test.seed" }] });
  const published: ChangeEvent[] = [];
  store.subscribe(["tasks"], (event) => published.push(event));
  const snapshot = store.snapshot(["tasks"]);
  const subscriptionId = ports.ids.id("sub");
  const client = new SubscriptionStore();
  client.applySnapshot({
    type: "snapshot",
    subscriptionId,
    asOf: snapshot.asOf,
    seq: snapshot.seq,
    chunk: { index: 0, last: true },
    rows: [],
  });

  let behind: Promise<unknown> | undefined;
  busyNext = true;
  const retried = commitWrites(store, insert(a));
  startBehind = () => {
    behind = commitWrites(store, insert(b));
  };
  await drive(ports.time, retried);
  await behind;

  expect(published.map((event) => event.seq)).toEqual([2, 3]);
  for (const event of published) {
    if (event.kind !== "row") continue;
    const row = wireRow(event.row, ids);
    client.applyChanged(
      decodeChanged({
        type: "changed",
        subscriptionId,
        seq: event.seq,
        entity: "task",
        id: row.id,
        row,
        op: event.op,
        rowVersion: row.version,
      }),
    );
  }
  expect([...client.rows.keys()].toSorted()).toEqual([`task/${a}`, `task/${b}`].toSorted());
});

test("a subscriber that commits while a change is being delivered does not overtake it for later subscribers", async () => {
  const { store } = fakeStore();
  await commitWrites(store, { audit: [{ entity: "test", id: "seed", decider: "rule:test.seed" }] });
  const seen: number[] = [];
  let reacted = false;
  store.subscribe(["tasks"], () => {
    if (reacted) return;
    reacted = true;
    void commitWrites(store, {
      changes: [{ op: "insert", entity: "task", id: "task_b", state: "queued", decider: "rule:test.react" }],
    });
  });
  store.subscribe(["tasks"], (event) => seen.push(event.seq));
  await commitWrites(store, {
    changes: [{ op: "insert", entity: "task", id: "task_a", state: "queued", decider: "rule:test.create" }],
  });
  expect(seen).toEqual([2, 3]);
});

test("change-event images are frozen: one subscriber cannot change what the next one sees", async () => {
  const { store } = fakeStore();
  const tampered: boolean[] = [];
  const seen: unknown[] = [];
  store.subscribe(["tasks"], (event) => {
    if (event.kind !== "row") return;
    tampered.push(Reflect.set(event.row, "state", "done"), Reflect.set(event.row.fields, "nested", 1));
    const tags = event.row.fields["tags"];
    if (Array.isArray(tags)) tampered.push(Reflect.set(tags, 0, "changed"));
  });
  store.subscribe(["tasks"], (event) => event.kind === "row" && seen.push(event.row));
  await commitWrites(store, {
    changes: [
      { op: "insert", entity: "task", id: "task_a", state: "queued", fields: { tags: ["a"] }, decider: "rule:t" },
    ],
  });
  expect(tampered).toEqual([false, false, false]);
  expect(seen).toMatchObject([{ state: "queued", fields: { tags: ["a"] } }]);
});
