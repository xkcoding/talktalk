import { expect, test } from "bun:test";

import { failure } from "../store/errors.ts";
import { query } from "../store/testing/fixture.ts";
import { Ingress } from "./ingress.ts";
import { CommandReceipts } from "./receipts.ts";
import { harness } from "./testing/harness.ts";
import { transportStore } from "./testing/store.ts";

const safe = (value: unknown) => !JSON.stringify(value).includes("private-fixture");

test("lost result reconnect returns the original receipt and never creates a second once effect", async () => {
  const h = transportStore();
  const wire = harness();
  const receipts = new CommandReceipts(h.store, (value) => wire.hooks.safe(value));
  const taskId = h.ports.ids.id("task");
  await h.commit(h.insert(taskId));
  let executions = 0;
  receipts.register("task.cancel", () => {
    executions += 1;
    return {
      result: {},
      effects: [{ type: "transport.fixture.once", payload: { taskId }, dedupeKey: "once-fixture" }],
    };
  });
  const cmd = { type: "command", commandId: h.ports.ids.id("cmd"), name: "task.cancel", args: { taskId } };
  const first = new Ingress({
    ...wire.options,
    hooks: {
      ...wire.hooks,
      command: receipts.run.bind(receipts),
      send: (frame) => {
        if (frame.type === "result") throw new Error("lost socket");
      },
    },
  });
  await first.receive(Buffer.from(`${JSON.stringify(wire.ownerHello)}\n${JSON.stringify(cmd)}\n`));
  expect(first.closed).toBe(true);
  expect(executions).toBe(1);
  const recorded = query(h.path, "SELECT seq, at FROM receipts WHERE command_id = ?", cmd.commandId)[0];
  expect(recorded).toBeDefined();
  h.ports.time.advance(5000);
  await h.commit(h.insert());
  const second = new Ingress({ ...wire.options, hooks: { ...wire.hooks, command: receipts.run.bind(receipts) } });
  await second.receive(Buffer.from(`${JSON.stringify(wire.ownerHello)}\n${JSON.stringify(cmd)}\n`));
  expect(wire.sent.at(-1)).toMatchObject({ type: "result", ok: true, receipt: { ...recorded, duplicate: true } });
  expect(executions).toBe(1);
  expect(query(h.path, "SELECT id FROM outbox")).toHaveLength(1);
  await second.receive(Buffer.from(`${JSON.stringify({ ...cmd, args: { taskId: h.ports.ids.id("task") } })}\n`));
  expect(wire.sent.at(-1)).toMatchObject({ type: "result", ok: false, error: { code: "conflict" } });
  expect(executions).toBe(1);
  second.close();
  wire.connection.close();
  h.store.close();
});

test("receipt follows publication; repeated command survives store restart", async () => {
  const h = transportStore();
  const actor = { kind: "owner" as const, uid: 501, pid: 80 };
  const commandId = h.ports.ids.id("cmd"),
    taskId = h.ports.ids.id("task");
  const command = { name: "task.cancel" as const, args: { taskId } };
  const receipts = new CommandReceipts(h.store, () => true);
  receipts.register("task.cancel", () => ({ result: {}, ...h.insert(taskId) }));
  const order: string[] = [];
  h.store.subscribe(["tasks"], () => {
    order.push("published");
  });
  const first = await receipts.run(actor, commandId, command);
  order.push("result");
  expect(order).toEqual(["published", "result"]);
  h.store.close();
  // Reopen the same persistent fixture and register the same domain command.
  const { Store } = await import("../store/store.ts");
  const reopened = Store.open({ path: h.path, registry: h.registry, ports: h.ports });
  const next = new CommandReceipts(reopened, () => true);
  next.register("task.cancel", () => {
    throw new Error("duplicate handler must not run");
  });
  const again = await next.run(actor, commandId, command);
  expect(first).toMatchObject({ type: "result", ok: true });
  if (first.type !== "result" || !first.receipt) throw new Error("missing receipt");
  expect(again).toEqual({ ...first, receipt: { ...first.receipt, duplicate: true } });
  reopened.close();
});

test.each(["domain deny", "invalid value", "unsafe result", "throw"])(
  "%s cannot persist an effect or leak diagnostics",
  async (variant) => {
    const h = transportStore();
    const receipts = new CommandReceipts(h.store, safe);
    let calls = 0;
    receipts.register("task.retry", () => {
      calls += 1;
      if (variant === "domain deny") return { reject: failure("not_permitted", "domain denied") };
      if (variant === "throw") throw new Error("private-fixture");
      return {
        result: variant === "unsafe result" ? { attemptId: "private-fixture", generation: 1 } : {},
        effects: [{ type: "fixture.once", payload: {}, dedupeKey: "fixture" }],
      };
    });
    const result = await receipts.run({ kind: "owner", uid: 501, pid: 80 }, h.ports.ids.id("cmd"), {
      name: "task.retry",
      args: { taskId: h.ports.ids.id("task") },
    });
    expect(result).toMatchObject({ type: "result", ok: false });
    expect(calls).toBe(1);
    expect(query(h.path, "SELECT id FROM outbox")).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("private-fixture");
    h.store.close();
  },
);

test("credential value handoff cannot be registered as a receipted command", () => {
  const h = transportStore();
  const receipts = new CommandReceipts(h.store, () => true);
  expect(() => receipts.register("credential.set", () => ({ result: {} }))).toThrow("command_registration_refused");
  h.store.close();
});
