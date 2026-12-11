import { expect, test } from "bun:test";

import { rowKey } from "../src/index.ts";
import { AT, ROWS, id } from "./support/fixtures.ts";
import { changed, harness, snapshot } from "./support/harness.ts";

const task = (n: number, extra: Record<string, unknown> = {}) => ({
  ...ROWS.task,
  id: `task_01JF3Q5Z8X9T2W4V6R7S8M0N${n}P`,
  ...extra,
});
const keys = (rows: ReadonlyMap<string, unknown>) => [...rows.keys()].toSorted();

async function subscribed() {
  const h = harness();
  const sub = h.client.subscribe(["tasks"]);
  await h.connect();
  return { ...h, sub };
}

test("subscribe is sent after hello; chunks are buffered and applied at the last one", async () => {
  const { port, sub } = await subscribed();
  expect(port.types()).toEqual(["hello", "subscribe"]);
  expect(port.sent[1]).toEqual({ type: "subscribe", subscriptionId: sub.id, topics: ["tasks"] });
  port.deliver(snapshot(sub.id, [task(1)], 40, 0, false));
  port.deliver(snapshot(sub.id, [task(2)], 40, 1, false));
  expect(sub.rows.size).toBe(0);
  port.deliver(snapshot(sub.id, [task(3)], 40, 2, true));
  expect(keys(sub.rows)).toEqual([1, 2, 3].map((n) => rowKey("task", task(n).id)).toSorted());
  expect({ asOf: sub.asOf, seq: sub.seq }).toEqual({ asOf: AT, seq: 40 });
});

test("reconnect resubscribes and replaces rows; rows absent from the new snapshot are dropped", async () => {
  const { port, scheduler, sub, connect } = await subscribed();
  port.deliver(snapshot(sub.id, [task(1), task(2)]));
  port.drop();
  expect(sub.rows.size).toBe(2); // stale, still shown
  scheduler.advance(250);
  await connect();
  expect(port.types(2)).toEqual(["hello", "subscribe"]);
  expect(port.sent[3]).toEqual({ type: "subscribe", subscriptionId: sub.id, topics: ["tasks"] });
  port.deliver(snapshot(sub.id, [task(2)], 55));
  expect(keys(sub.rows)).toEqual([rowKey("task", task(2).id)]);
  expect(sub.seq).toBe(55);
});

test("duplicate seq is dropped; a seq gap is applied without asking for a replay", async () => {
  const { port, sub } = await subscribed();
  port.deliver(snapshot(sub.id, [task(1)], 37));
  port.deliver(changed(sub.id, 37, task(1, { title: "old" })));
  expect(sub.rows.get(rowKey("task", task(1).id))).toMatchObject({ title: ROWS.task.title });
  port.deliver(changed(sub.id, 41, task(1, { title: "new" })));
  expect(sub.rows.get(rowKey("task", task(1).id))).toMatchObject({ title: "new" });
  port.deliver(changed(sub.id, 40, task(1, { title: "older" })));
  expect(sub.rows.get(rowKey("task", task(1).id))).toMatchObject({ title: "new" });
  port.deliver(changed(sub.id, 42, null, { entity: "task", id: task(1).id }));
  expect(sub.rows.size).toBe(0);
  expect(port.types(2)).toEqual([]);
});

test("INV-PROTOCOL-008: two rows changed in one transaction share a seq and are both applied; repeats are dropped", async () => {
  const { port, sub } = await subscribed();
  port.deliver(snapshot(sub.id, [task(1)], 40));
  const a = { ...changed(sub.id, 41, task(1, { title: "a", version: 4 })), op: "update", rowVersion: 4 };
  const b = { ...changed(sub.id, 41, task(2)), op: "insert", rowVersion: 3 };
  port.deliver(a);
  port.deliver(b);
  expect(keys(sub.rows)).toEqual([1, 2].map((n) => rowKey("task", task(n).id)).toSorted());
  expect(sub.rows.get(rowKey("task", task(1).id))).toMatchObject({ title: "a" });
  port.deliver({ ...b, row: task(2, { title: "replayed" }) });
  port.deliver({ ...changed(sub.id, 41, null, { entity: "task", id: task(1).id }), op: "delete", rowVersion: 4 });
  expect(sub.rows.get(rowKey("task", task(2).id))).toMatchObject({ title: ROWS.task.title });
  expect(sub.rows.has(rowKey("task", task(1).id))).toBe(false);
  expect(sub.seq).toBe(41);
});

test("1.0 frames without op or rowVersion are told apart by the row's version", async () => {
  const { port, sub } = await subscribed();
  port.deliver(snapshot(sub.id, [], 40));
  port.deliver(changed(sub.id, 41, task(1, { title: "first" })));
  port.deliver(changed(sub.id, 41, task(2)));
  port.deliver(changed(sub.id, 41, task(1, { title: "same identity" })));
  expect(sub.rows.size).toBe(2);
  expect(sub.rows.get(rowKey("task", task(1).id))).toMatchObject({ title: "first" });
});

test("changes that arrive before the snapshot completes are applied after it, if newer", async () => {
  const { port, sub } = await subscribed();
  port.deliver(changed(sub.id, 39, task(1, { title: "stale" })));
  port.deliver(changed(sub.id, 42, task(2)));
  port.deliver(snapshot(sub.id, [task(1)], 40));
  expect(sub.rows.get(rowKey("task", task(1).id))).toMatchObject({ title: ROWS.task.title });
  expect(sub.rows.has(rowKey("task", task(2).id))).toBe(true);
});

test.each([
  ["not JSON", "{nope"],
  ["a core-owned row", JSON.stringify(changed(id("sub"), 41, { entity: "core", id: "core" }))],
  [
    "a reason on a reasonless state",
    JSON.stringify(changed(id("sub"), 41, task(1, { state: "running", reason: "owner_input" }))),
  ],
])("a malformed inbound frame (%s) closes and reconnects with a fresh snapshot", async (_name, line) => {
  const { port, scheduler, client, sub, connect } = await subscribed();
  port.deliver(snapshot(sub.id, [task(1)]));
  port.deliverRaw(line.replace(id("sub"), sub.id));
  expect(port.closes).toBe(1);
  expect(client.connection.state).toBe("reconnecting");
  scheduler.advance(250);
  await connect();
  expect(port.types(2)).toEqual(["hello", "subscribe"]);
});

test("a snapshot chunk out of order is a stream violation", async () => {
  const { port, sub } = await subscribed();
  port.deliver(snapshot(sub.id, [task(1)], 40, 1, true));
  expect(port.closes).toBe(1);
});

test("a non-fatal error for the subscription (unknown topic) is surfaced on it", async () => {
  const { port, sub } = await subscribed();
  let notified = 0;
  sub.onChange(() => (notified += 1));
  port.deliver({
    type: "error",
    error: { code: "invalid_args", message: "unknown topic jobs", retryable: false },
    fatal: false,
    ref: { subscriptionId: sub.id },
  });
  expect(sub.error).toMatchObject({ code: "invalid_args" });
  expect(notified).toBe(1);
  expect(port.closes).toBe(0);
});

test("unsubscribe stops resubscribing", async () => {
  const { port, scheduler, sub, connect } = await subscribed();
  sub.unsubscribe();
  expect(port.sent.at(-1)).toEqual({ type: "unsubscribe", subscriptionId: sub.id });
  port.drop();
  scheduler.advance(250);
  await connect();
  expect(port.types(3)).toEqual(["hello"]);
});
