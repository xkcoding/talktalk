import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { toTimestamp } from "@talktalk/protocol";

import { failure } from "./errors.ts";
import { commitWrites, count, createTask, effect, fakeStore, FX, query } from "./testing/fixture.ts";
import type { ChangeEvent, Command, JsonValue, Writes } from "./types.ts";
import { OutboxWorker } from "./worker.ts";

const start = (id: string, expectedVersion: number): Writes => ({
  changes: [{ op: "update", entity: "task", id, expectedVersion, state: "running", decider: "rule:test.start" }],
});

function command(store: ReturnType<typeof fakeStore>["store"], args: JsonValue = {}): Command {
  return { commandId: store.ports.ids.id("cmd"), name: "test.cmd", args, actor: "owner" };
}

describe("command receipts", () => {
  test("INV-STORE-001: a duplicate commandId returns the original result without running the handler", async () => {
    const { store, path } = fakeStore();
    let calls = 0;
    const cmd = command(store, { taskId: "task_a" });
    const handler = () => (
      (calls += 1),
      { result: { created: "task_a" }, ...createTask("task_a"), effects: [effect(FX.once, "dk")] }
    );
    const first = await store.commit(cmd, handler);
    const again = await store.commit(cmd, handler);
    expect(first).toMatchObject({ ok: true, value: { created: "task_a" }, duplicate: false });
    expect(again).toMatchObject({ ok: true, value: { created: "task_a" }, duplicate: true });
    expect(calls).toBe(1);
    expect([
      count(path, "fixture_tasks"),
      count(path, "outbox"),
      count(path, "receipts"),
      count(path, "audit"),
    ]).toEqual([1, 1, 1, 1]);
  });

  test("rejections are receipted: resubmitting returns the same error without running the handler", async () => {
    const { store } = fakeStore();
    let calls = 0;
    const cmd = command(store);
    const reject = { reject: failure("gate_refused", "instance not ready", { reason: "instance_not_ready" }) };
    const handler = () => ((calls += 1), reject);
    expect(await store.commit(cmd, handler)).toMatchObject({ ok: false, error: reject.reject, duplicate: false });
    expect(await store.commit(cmd, handler)).toMatchObject({ ok: false, error: reject.reject, duplicate: true });
    expect(calls).toBe(1);
  });

  test("INV-STORE-010: a reused commandId with a different payload is rejected and audited", async () => {
    const { store, path } = fakeStore();
    const cmd = command(store, { n: 1 });
    await store.commit(cmd, () => ({ result: null, ...createTask("task_a") }));
    const reused = await store.commit({ ...cmd, args: { n: 2 } }, () => ({ result: null, ...createTask("task_b") }));
    expect(reused.ok ? undefined : reused.error.code).toBe("command_id_conflict");
    expect(count(path, "fixture_tasks")).toBe(1);
    expect(count(path, "audit", "decider = 'code:store.receipts' AND entity_id = ?", cmd.commandId)).toBe(1);
  });
});

describe("version compare-and-set", () => {
  test("a stale expected version rolls back, is receipted as stale_version, and the row keeps its version", async () => {
    const { store, path } = fakeStore();
    await commitWrites(store, createTask("task_a"));
    for (let version = 1; version < 7; version += 1) {
      await commitWrites(store, {
        changes: [
          {
            op: "update",
            entity: "task",
            id: "task_a",
            expectedVersion: version,
            fields: { n: version },
            decider: "rule:test.touch",
          },
        ],
      });
    }
    const cmd = command(store);
    const stale = await store.commit(cmd, () => ({
      result: null,
      ...start("task_a", 6),
      effects: [effect(FX.once, "dk")],
    }));
    expect(stale.ok ? undefined : stale.error.code).toBe("stale_version");
    expect(query(path, "SELECT version, state FROM fixture_tasks")).toEqual([{ version: 7, state: "queued" }]);
    expect(count(path, "outbox")).toBe(0);
    expect(count(path, "receipts", "command_id = ? AND ok = 0", cmd.commandId)).toBe(1);
  });

  test("version, since and asOf advance with the commit clock; a fields-only change keeps since", async () => {
    const { store, ports } = fakeStore();
    await commitWrites(store, createTask("task_a"));
    ports.time.advance(5_000);
    await commitWrites(store, start("task_a", 1));
    ports.time.advance(5_000);
    await commitWrites(store, {
      changes: [
        {
          op: "update",
          entity: "task",
          id: "task_a",
          expectedVersion: 2,
          fields: { note: "x" },
          decider: "rule:test.note",
        },
      ],
    });
    const row = store.snapshot(["tasks"]).rows[0];
    expect(row).toMatchObject({
      version: 3,
      state: "running",
      since: toTimestamp(ports.clock.wallMs() - 5_000),
      asOf: ports.clock.now(),
    });
    expect(row?.fields).toEqual({ generation: 1, note: "x" });
  });

  test("an unlisted transition is refused with invalid_transition and receipted", async () => {
    const { store } = fakeStore();
    await commitWrites(store, createTask("task_a"));
    const outcome = await commitWrites(store, {
      changes: [
        { op: "update", entity: "task", id: "task_a", expectedVersion: 1, state: "done", decider: "rule:test.done" },
      ],
    });
    expect(outcome.ok ? undefined : outcome.error.code).toBe("invalid_transition");
  });
});

describe("append-only audit log", () => {
  test("INV-STORE-008: UPDATE and DELETE on the audit table fail inside the database", async () => {
    const { store, path } = fakeStore();
    await commitWrites(store, createTask("task_a"));
    const db = new Database(path);
    for (const sql of [
      "UPDATE audit SET decider = 'x'",
      "DELETE FROM audit",
      "INSERT INTO audit (seq, at, actor, entity, entity_id, decider) VALUES (5, 't', 'a', 'e', 'i', 'd')",
    ]) {
      expect(() => db.transaction(() => db.run(sql))()).toThrow();
    }
    db.close();
    expect(query(path, "SELECT seq, decider FROM audit")).toEqual([{ seq: 1, decider: "rule:test.create" }]);
  });

  test("INV-STORE-008: the sequence stays gapless across a rolled-back command", async () => {
    const { store, path } = fakeStore();
    for (let i = 1; i <= 10; i += 1) await commitWrites(store, createTask(`task_${i}`));
    const id = store.ports.ids.id("effect");
    // Audit row 11 is inserted, then the duplicate outbox id fails: the whole transaction rolls back.
    const failed = await commitWrites(store, {
      ...createTask("task_x"),
      effects: [
        { ...effect(FX.once, "a"), id },
        { ...effect(FX.once, "b"), id },
      ],
    });
    expect(failed.ok).toBe(false);
    await commitWrites(store, createTask("task_11"));
    expect(query(path, "SELECT seq FROM audit ORDER BY seq").map((row) => row["seq"])).toEqual(
      Array.from({ length: 11 }, (_, i) => i + 1),
    );
    expect(query(path, "SELECT entity_id FROM audit WHERE seq = 11")).toEqual([{ entity_id: "task_11" }]);
  });

  test("a transition without a decider is refused with missing_decider and nothing is written", async () => {
    const { store, path } = fakeStore();
    const outcome = await commitWrites(store, {
      changes: [{ op: "insert", entity: "task", id: "task_a", state: "queued", decider: "" }],
    });
    expect(outcome.ok ? undefined : outcome.error.code).toBe("missing_decider");
    expect([count(path, "receipts"), count(path, "audit"), count(path, "fixture_tasks")]).toEqual([0, 0, 0]);
    expect(store.health).toBe("ok");
  });
});

async function seededRun(): Promise<unknown[]> {
  const { store, path } = fakeStore(42);
  await commitWrites(store, {
    ...createTask("task_a"),
    effects: [effect(FX.once, "dk"), effect(FX.idempotent, "dk2")],
  });
  await commitWrites(store, start("task_a", 1));
  store.close();
  return [
    query(path, "SELECT * FROM audit"),
    query(path, "SELECT * FROM outbox"),
    query(path, "SELECT * FROM receipts"),
  ];
}

describe("publish and execute only after commit", () => {
  test("INV-STORE-005 INV-OUTBOX-001: a command failing before COMMIT is never published or executed", async () => {
    let failBeforeCommit = false;
    const { store, log } = fakeStore(1, {
      hooks: {
        beforeCommit: () => {
          if (failBeforeCommit) throw new Error("fault before COMMIT");
        },
      },
    });
    const seen: ChangeEvent[] = [];
    store.subscribe(["tasks"], (event) => seen.push(event));
    const worker = new OutboxWorker(store, { id: "w1" });
    worker.start();
    failBeforeCommit = true;
    const outcome = await commitWrites(store, { ...createTask("task_a"), effects: [effect(FX.once, "dk")] });
    await worker.idle();
    expect(outcome.ok ? undefined : outcome.error.code).toBe("store_unavailable");
    expect(seen).toEqual([]);
    expect(log).toEqual([]);
  });

  test("INV-STORE-005: committed changes are published in sequence order, after the transaction committed", async () => {
    const { store, path } = fakeStore();
    for (let i = 1; i <= 10; i += 1) await commitWrites(store, createTask(`task_${String(i).padStart(2, "0")}`));
    for (let i = 1; i <= 10; i += 1) await commitWrites(store, start(`task_${String(i).padStart(2, "0")}`, 1));
    const seen: { seq: number; id: string; visibleToOthers: number }[] = [];
    store.subscribe(["tasks"], (event) =>
      seen.push({
        seq: event.seq,
        id: event.kind === "row" ? event.row.id : "",
        visibleToOthers: count(path, "audit", "seq = ?", event.seq),
      }),
    );
    await commitWrites(store, { changes: [...createTask("task_x").changes!, ...createTask("task_y").changes!] });
    expect(seen).toEqual([
      { seq: 21, id: "task_x", visibleToOthers: 1 },
      { seq: 22, id: "task_y", visibleToOthers: 1 },
    ]);
  });

  test("the same command sequence with the same seed writes identical ids, audit rows and outbox rows", async () => {
    expect(await seededRun()).toEqual(await seededRun());
  });
});
