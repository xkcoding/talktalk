// Test-root guard: `bun test` reads bunfig.toml from the current directory only, so every
// directory that holds tests must have a bunfig.toml that preloads the isolation guards.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";

import { repoFiles } from "../src/index.ts";

const ROOT = path.resolve(import.meta.dir, "../../..");
const PRELOAD = path.join(ROOT, "packages/testkit/src/preload.ts");
const ROOTS = ["scripts", "apps/core", "apps/shell", "packages/protocol", "packages/testkit"];

async function preloads(dir: string): Promise<string[]> {
  const file = path.join(ROOT, dir, "bunfig.toml");
  if (!existsSync(file)) return [];
  const config: { test?: { preload?: string[] } } = Bun.TOML.parse(await Bun.file(file).text());
  return (config.test?.preload ?? []).map((entry) => path.resolve(ROOT, dir, entry));
}

test("every test root preloads the isolation guards", async () => {
  const tests = repoFiles(ROOT, ["*.test.ts", "*.test.tsx"]).filter((file) => !file.includes("/fixtures/"));
  const missing: string[] = [];
  for (const dir of [".", ...ROOTS]) {
    const hasTests = dir === "." ? tests.length > 0 : tests.some((file) => file.startsWith(`${dir}/`));
    if (hasTests && !(await preloads(dir)).includes(PRELOAD)) missing.push(dir);
  }
  expect(missing).toEqual([]);
});

test("this run is isolated", () => {
  expect(Reflect.get(globalThis, Symbol.for("talktalk.isolation"))).toBeDefined();
});
