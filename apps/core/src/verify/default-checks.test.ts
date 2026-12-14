import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fixture } from "../dispatch/fixture.ts";
import { registerDefaults, confirmDefaults, defaultsFor, detectDefaults } from "./default-checks.ts";

test.each([
  [
    "package.json",
    '{"scripts":{"check:fast":"x","lint":"x","test":"x","typecheck":"x","deploy":"x","check":"x"}}',
    ["bun run check", "bun run check:fast", "bun run test", "bun run lint", "bun run typecheck"],
  ],
  ["Makefile", "test:\ncheck: foo\n", ["make test", "make check"]],
  ["go.mod", "", ["go test ./..."]],
  ["Cargo.toml", "", ["cargo test"]],
  ["openspec", "", ["openspec validate one --strict"]],
  ["", "", []],
] as const)("detect %s", (name, body, expected) => {
  const root = mkdtempSync(join(tmpdir(), "checks-"));
  if (name === "openspec") mkdirSync(join(root, name));
  else if (name) writeFileSync(join(root, name), body);
  const plan = defaultsFor([], "repo", "one", detectDefaults(root));
  expect(plan.defaultChecks).toBe("unconfirmed");
  expect(plan.none).toBe(!expected.length);
  expect(plan.checks.map((x) => x.command)).toEqual([...expected]);
  expect(plan.checks.every((x) => x.source.startsWith(name) && x.status === "runnable")).toBe(true);
});
test("confirmation is per repository, editable and only the owner can save", async () => {
  const { store, command } = await fixture({}, registerDefaults);
  try {
    const read = (repo = "a") => defaultsFor(store.snapshot(["verification"]).records, repo, "two", []);
    const check = { command: "openspec validate <id> --strict", source: "openspec/" };
    expect((await store.commit(command("confirm", "module:dispatch"), confirmDefaults("a", []))).ok).toBe(false);
    expect((await store.commit(command("confirm"), confirmDefaults("a", [check, check]))).ok).toBe(true);
    expect(read().checks.map((x) => x.command)).toEqual(["openspec validate two --strict"]);
    expect(read("b").defaultChecks).toBe("unconfirmed");
    expect((await store.commit(command("confirm"), confirmDefaults("a", []))).ok).toBe(true);
    expect(read()).toMatchObject({ none: true, defaultChecks: "confirmed" });
  } finally {
    store.close();
  }
});
