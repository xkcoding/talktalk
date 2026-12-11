import { expect, test } from "bun:test";

import { failure } from "./errors.ts";
import { commitWrites, createTask, fakeStore } from "./testing/fixture.ts";
import type { ChangeEvent, Command } from "./types.ts";

function command(store: ReturnType<typeof fakeStore>["store"]): Command {
  return { commandId: store.ports.ids.id("cmd"), name: "test.cmd", args: {}, actor: "owner" };
}

test("an accepted command carries receipt {seq, at}; seq covers every change it published", async () => {
  const { store, ports } = fakeStore();
  for (let n = 1; n <= 20; n += 1) await store.commit(command(store), () => ({ result: null, audit: [audit(n)] }));
  const events: ChangeEvent[] = [];
  store.subscribe(["tasks"], (event) => events.push(event));
  const at = ports.clock.now();
  const outcome = await commitWrites(store, {
    changes: [...(createTask("task_a").changes ?? []), ...(createTask("task_b").changes ?? [])],
  });
  expect(outcome).toMatchObject({ ok: true, receipt: { seq: 22, at } });
  expect(events.map((event) => event.seq)).toEqual([21, 22]);
});

test("a duplicate returns the original receipt even after the audit sequence advanced", async () => {
  const { store, ports } = fakeStore();
  const cmd = command(store);
  const first = await store.commit(cmd, () => ({ result: "r", ...createTask("task_a") }));
  ports.time.advance(5_000);
  await commitWrites(store, createTask("task_b"));
  const again = await store.commit(cmd, () => ({ result: "r", ...createTask("task_c") }));
  expect(first).toMatchObject({ ok: true, value: "r", receipt: { seq: 1 } });
  expect(again).toEqual({ ...first, duplicate: true });
});

test("a receipted rejection carries its receipt; an unreceipted refusal carries none", async () => {
  const { store } = fakeStore();
  await commitWrites(store, createTask("task_a"));
  const cmd = command(store);
  const reject = { reject: failure("gate_refused", "not ready") };
  const first = await store.commit(cmd, () => reject);
  const again = await store.commit(cmd, () => reject);
  expect(first).toMatchObject({ ok: false, duplicate: false, receipt: { seq: 1 } });
  expect(again).toEqual({ ...first, duplicate: true });
  const conflict = await store.commit({ ...cmd, args: { other: true } }, () => reject);
  expect(conflict.ok ? undefined : conflict.error.code).toBe("command_id_conflict");
  expect(conflict.receipt).toBeUndefined();
});

function audit(n: number) {
  return { entity: "fixture", id: `n${n}`, decider: "rule:test.audit" };
}
