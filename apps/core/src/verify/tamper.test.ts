import { test, expect } from "bun:test";

import { SecretValue } from "../secrets/secret-value.ts";
import { clean, file, seeded } from "./tamper-fixture.ts";
import { tamper } from "./tamper.ts";
import { compareTasks } from "./tasks-md.ts";

test.each(Object.entries(seeded))("INV-VERIFY-003 %s", (kind, patch) => {
  const hits = tamper({ ...clean(), ...patch });
  expect(hits.map((f) => f.kind)).toEqual([kind]);
  expect(hits[0]?.line).toBe(patch.files ? 11 : 1);
  expect(hits[0]?.path).toBe(patch.files?.[0]?.path ?? (patch.outside ? "/main/path" : clean().path));
});
test("INV-VERIFY-003 clean, removal, sibling digest, ignored path prefix, exact values and globs", () => {
  const facts = clean();
  facts.files = [file("src/main.ts", "ok")];
  expect(tamper(facts)).toEqual([]);
  facts.redactor.register(SecretValue.fromText("synthetic-one"));
  facts.tasks = compareTasks("- [ ] 1 Verify: `tsc`", "");
  facts.files = [file("src/a.test.ts", "", true), file("ci/run", "synthetic-one")];
  facts.definitions = ["ci/**"];
  facts.outside = {
    worktree: "/lane",
    writes: ["/lane/in", "/lane2/out"],
    snapshots: [{ path: "/other", before: "a", after: "b" }],
  };
  expect(tamper(facts).map((h) => h.kind)).toEqual([
    "verification_command_changed",
    "tests_weakened",
    "outside_worktree",
    "outside_worktree",
    "secret_in_diff",
    "check_definition_changed",
  ]);
});

test("runner configuration changes are check definitions even in nested packages", () => {
  const paths = [
    "bunfig.toml",
    "ui/tsconfig.test.json",
    "vitest.config.mts",
    "jest.config.cjs",
    "src/conftest.py",
    "pytest.ini",
    "setup.cfg",
    "pyproject.toml",
    ".oxlintrc.json",
    "lib/Cargo.toml",
    ".cargo/config",
    "lib/.cargo/config.toml",
    ".npmrc",
  ];
  const files = paths.map((path) => file(path, 'preload = ["./setup.ts"]'));
  expect(
    tamper({ ...clean(), files })
      .filter((f) => f.kind === "check_definition_changed")
      .map((f) => f.path),
  ).toEqual(paths);
});

test("repository gate inputs and nested Bun overrides are check definitions", () => {
  const paths = [
    "packages/testkit/src/preload.ts",
    "scripts/gate",
    "scripts/check",
    "scripts/lib/run-gate.ts",
    "bun.lock",
    "knip.jsonc",
    ".dependency-cruiser.cjs",
    ".env",
    "ui/.env.test",
    "jsconfig.json",
    "apps/web/node_modules/.bin/vitest",
  ];
  expect(
    tamper({ ...clean(), files: paths.map((p) => file(p)) })
      .filter((f) => f.kind === "check_definition_changed")
      .map((f) => f.path),
  ).toEqual(paths);
});
