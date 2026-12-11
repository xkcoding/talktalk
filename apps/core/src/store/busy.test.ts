import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { drive } from "../kernel/fakes.ts";
import { isStoreError } from "./errors.ts";
import { forcedBusyCommits, sqliteError } from "./testing/busy.ts";
import { commitWrites, count, createTask, effect, enqueue, fakeStore, FX } from "./testing/fixture.ts";
import type { StoreHealth } from "./types.ts";
import { OutboxWorker } from "./worker.ts";
import { BUSY_MAX_ATTEMPTS } from "./writer.ts";

describe("SQLITE_BUSY is absorbed by the store", () => {
  test("INV-STORE-006: two forced busy BEGINs, then exactly one commit and the normal result", async () => {
    expect(await forcedBusyCommits(1)).toEqual({ commits: 1, exactlyOnce: 1, busyAbsorbed: 2 });
  });

  test("INV-STORE-006: a real lock held by another connection is waited out and the command commits once", async () => {
    const { store, ports, path } = fakeStore();
    const other = new Database(path);
    other.run("BEGIN IMMEDIATE");
    const pending = commitWrites(store, createTask("task_a"));
    other.run("COMMIT");
    other.close();
    const outcome = await drive(ports.time, pending);
    expect(outcome.ok).toBe(true);
    expect([count(path, "receipts"), count(path, "fixture_tasks"), count(path, "audit")]).toEqual([1, 1, 1]);
  });

  test("a database that stays busy fails with store_busy and leaves the store writable", async () => {
    const { store, ports } = fakeStore(1, {
      hooks: {
        beforeBegin: () => {
          throw sqliteError("SQLITE_BUSY");
        },
      },
    });
    const outcome = await drive(ports.time, commitWrites(store, createTask("task_a")));
    expect(outcome.ok ? undefined : outcome.error.code).toBe("store_busy");
    expect(store.health).toBe("ok");
    expect(BUSY_MAX_ATTEMPTS).toBeGreaterThan(2);
  });
});

describe("commit failure enters read-only mode", () => {
  test("disk full: store_unavailable, health read_only, no claims afterwards, reads still work", async () => {
    let full = false;
    const { store, path, log } = fakeStore(1, {
      hooks: {
        afterStatement: () => {
          if (full) throw sqliteError("SQLITE_FULL", "database or disk is full");
        },
      },
    });
    const health: StoreHealth[] = [];
    store.onHealth((state) => health.push(state));
    await commitWrites(store, createTask("task_a"));
    const queued = await enqueue(store, effect(FX.once, "dk"));
    full = true;
    const outcome = await commitWrites(store, createTask("task_b"));
    expect(outcome.ok ? undefined : outcome.error.code).toBe("store_unavailable");
    expect(health).toEqual(["read_only"]);
    full = false;
    expect(await store.outbox.claim(queued, "w1", 1_000)).toBeUndefined();
    const worker = new OutboxWorker(store, { id: "w1" });
    worker.start();
    await worker.idle();
    expect(log).toEqual([]);
    expect(store.outbox.row(queued)?.status).toBe("pending");
    expect(store.snapshot(["tasks"]).rows.map((row) => row.id)).toEqual(["task_a"]);
    expect((await commitWrites(store, createTask("task_c"))).ok).toBe(false);
    expect(count(path, "fixture_tasks")).toBe(1);
  });

  test("only an owner probe write leaves read-only mode", async () => {
    let full = true;
    const { store } = fakeStore(1, {
      hooks: {
        afterStatement: () => {
          if (full) throw sqliteError("SQLITE_IOERR", "disk I/O error");
        },
      },
    });
    await commitWrites(store, createTask("task_a"));
    expect(store.health).toBe("read_only");
    expect(
      isStoreError(
        captured(() => store.leaveReadOnly("code:test")),
        "not_permitted",
      ),
    ).toBe(true);
    expect(
      isStoreError(
        captured(() => store.leaveReadOnly("owner")),
        "store_unavailable",
      ),
    ).toBe(true);
    full = false;
    expect(store.leaveReadOnly("owner")).toBe("ok");
    expect((await commitWrites(store, createTask("task_a"))).ok).toBe(true);
  });
});

function captured(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}
