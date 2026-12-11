import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { openSync, readFileSync, writeSync, closeSync } from "node:fs";

import { isStoreError } from "./errors.ts";
import { commitWrites, count, createTask, fakeStore, openFixtureStore, query, tempDb } from "./testing/fixture.ts";

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

function openError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("single writer with full durability", () => {
  test("pragmas are read back at open: wal, FULL, fullfsync, checkpoint_fullfsync", () => {
    const seen = new Map<string, unknown>();
    const { store, path } = openFixtureStore({
      hooks: { readPragma: (name, value) => (seen.set(name, value), value) },
    });
    expect(Object.fromEntries(seen)).toEqual({
      journal_mode: "wal",
      synchronous: 2,
      fullfsync: 1,
      checkpoint_fullfsync: 1,
      foreign_keys: 1,
    });
    store.close();
    expect(query(path, "PRAGMA journal_mode")[0]?.["journal_mode"]).toBe("wal");
  });

  test.each([
    ["journal_mode", "delete"],
    ["synchronous", 1],
    ["fullfsync", 0],
    ["checkpoint_fullfsync", 0],
  ])("a read-back of %s = %p refuses to open with store_misconfigured", (pragma, value) => {
    const file = tempDb();
    const error = openError(() =>
      openFixtureStore({ path: file, hooks: { readPragma: (name, raw) => (name === pragma ? value : raw) } }),
    );
    expect(isStoreError(error, "store_misconfigured")).toBe(true);
    openFixtureStore({ path: file }).store.close(); // the refused open released the writer lock
  });

  test("a second writer is refused with store_locked and the first store is unaffected", async () => {
    const first = fakeStore();
    const error = openError(() => openFixtureStore({ path: first.path }));
    expect(isStoreError(error, "store_locked")).toBe(true);
    expect((await commitWrites(first.store, createTask("task_a"))).ok).toBe(true);
    first.store.close();
    const again = openFixtureStore({ path: first.path });
    expect(count(again.path, "fixture_tasks")).toBe(1);
    again.store.close();
  });
});

async function populated(): Promise<string> {
  const { store, path } = fakeStore();
  for (let i = 0; i < 60; i += 1) await commitWrites(store, createTask(`task_${i}`, i));
  store.close();
  return path;
}

function overwrite(file: string, stripes: readonly (readonly [number, number])[]): void {
  const fd = openSync(file, "r+");
  for (const [offset, length] of stripes) writeSync(fd, Buffer.alloc(length, 0xa5), 0, length, offset);
  closeSync(fd);
}

describe("integrity check before use (INV-STORE-009)", () => {
  const pageHeaders = Array.from({ length: 12 }, (_, i) => [4096 * (2 + 2 * i), 64] as const);

  test.each([
    ["corrupted b-tree pages", pageHeaders],
    ["a corrupted file header", [[0, 100] as const]],
  ])(
    "INV-STORE-009: %s stop the core with store_corrupt naming the file and leave its bytes unchanged",
    async (_name, stripes) => {
      const file = await populated();
      overwrite(file, stripes);
      const before = sha(file);
      const error = openError(() => openFixtureStore({ path: file }));
      expect(isStoreError(error, "store_corrupt")).toBe(true);
      expect(isStoreError(error) ? error.details?.["path"] : undefined).toBe(file);
      expect(sha(file)).toBe(before);
      expect(
        isStoreError(
          openError(() => openFixtureStore({ path: file })),
          "store_corrupt",
        ),
      ).toBe(true);
    },
  );
});
