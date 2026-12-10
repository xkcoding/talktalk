// Import boundaries inside the protocol package (design.md D2, D10): the state-table set is
// dependency-free, because design/scripts/status.ts imports parity.ts although design/ is not a
// workspace member; the client library is platform-free (D10).
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";

const SRC = path.resolve(import.meta.dir, "../src");
const STATE_SET = ["states.ts", "risks.ts", "guard.ts", "notify.ts", "parity.ts"];
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;

const scan = (source: string): string[] => [...source.matchAll(SPECIFIER)].map((match) => match[1] ?? "");
const specifiers = async (file: string): Promise<string[]> => scan(await Bun.file(file).text());

test("the state-table set imports nothing outside itself", async () => {
  const outside: string[] = [];
  for (const file of STATE_SET) {
    for (const spec of await specifiers(path.join(SRC, file))) {
      if (!STATE_SET.map((name) => `./${name}`).includes(spec)) outside.push(`${file}: ${spec}`);
    }
  }
  expect(outside).toEqual([]);
});

const PLATFORM = /^(bun|bun:.*|node:.*|@tauri-apps\/.*)$/;

test("the client library imports no platform module (bun, bun:*, node:*, @tauri-apps/*)", async () => {
  const dir = path.join(SRC, "client");
  const files = readdirSync(dir).filter((file) => file.endsWith(".ts"));
  expect(files.toSorted()).toEqual(["backoff.ts", "client.ts", "ports.ts", "store.ts"]);
  const platform: string[] = [];
  for (const file of files) {
    for (const spec of await specifiers(path.join(dir, file)))
      if (PLATFORM.test(spec)) platform.push(`${file}: ${spec}`);
  }
  expect(platform).toEqual([]);
});

test.each(["bun", "bun:sqlite", "node:fs", "@tauri-apps/api"])("%s counts as a platform module", (spec) => {
  expect(PLATFORM.test(spec)).toBe(true);
});

test.each([
  ['import { x } from "node:fs";', ["node:fs"]],
  ['import type { Y } from "bun";', ["bun"]],
  ['export * from "./states.ts";', ["./states.ts"]],
  ['const m = await import("@tauri-apps/api");', ["@tauri-apps/api"]],
  ['import "./side-effect.ts";', ["./side-effect.ts"]],
] as const)("specifier scan finds %s", (source, expected) => {
  expect(scan(source)).toEqual([...expected]);
});
