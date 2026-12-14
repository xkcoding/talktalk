import { expect, test } from "bun:test";
import { existsSync, statSync, mkdirSync, writeFileSync, symlinkSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";

import { git } from "../../dispatch/git.ts";
import { repository } from "../../dispatch/testing.ts";
import { checkWiring, parseRun, checkCheckout } from "./real-lane.ts";

const pin = "a".repeat(64);
const args = ["--check", "--id", "a123", "--manifest-sha256", pin];
const live = ["--run", ...args.slice(1)];
test("strict argument and opt-in gates precede any I/O", () => {
  expect(parseRun(args, {}).mode).toBe("--check");
  expect(parseRun(live, { TT_REAL_AGENTS: "1" }).mode).toBe("--run");
  for (const argv of [live, args]) {
    for (const key of ["CI", "GITHUB_ACTIONS"]) expect(() => parseRun(argv, { [key]: "" })).toThrow("CI");
  }
  expect(() => parseRun(args, { TT_REAL_AGENTS: "0" })).toThrow("TT_REAL_AGENTS");
  expect(() => parseRun(live, {})).toThrow("TT_REAL_AGENTS");
  for (const bad of [
    args.slice(0, 4),
    [...args, "x"],
    args.with(0, "--help"),
    args.with(3, "--id"),
    args.with(1, "--other"),
  ])
    expect(() => parseRun(bad, {})).toThrow("arguments");
  for (const id of ["", "../a", "x/y", "a b", "-x", "a".repeat(100)])
    expect(() => parseRun(args.with(2, id), {})).toThrow("run ID");
  expect(() => parseRun(args.with(4, "unknown"), {})).toThrow("manifest");
});

test("offline checkout refuses untracked, dirty, staged, symlinked and reused inputs", async () => {
  const { repo } = await repository();
  const path = join(repo, "apps/core/src/verify/cli/real-lane.ts");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "tracked");
  const check = () => checkCheckout(repo, "a123");
  expect(check).toThrow("untracked");
  await git(repo, ["add", "apps"]);
  await git(repo, ["commit", "-m", "test: supervisor"]);
  expect(check).not.toThrow();
  writeFileSync(path, "changed");
  expect(check).toThrow("dirty");
  await git(repo, ["add", "apps"]);
  expect(check).toThrow("dirty");
  await git(repo, ["commit", "-m", "test: update"]);
  writeFileSync(join(repo, "unexpected"), "extra");
  expect(check).toThrow("dirty");
  renameSync(path, path + ".orig");
  symlinkSync(path + ".orig", path);
  expect(check).toThrow("supervisor");
  mkdirSync(join(repo, "target/u1/a123"), { recursive: true });
  expect(check).toThrow("reused");
}, 15000);

test("production wiring refusal names both owners and each required registration matters", () => {
  const reason = /C16 slice1-closed-loop-e2e task 1.1 and the C6 serve follow-up/;
  expect(() => checkWiring()).toThrow(reason);
  const effects = ["dispatch.openLane", "dispatch.stop", "verification.requested", "verification.final"];
  let dir = "";
  const inspect = (omit?: string) =>
    checkWiring([
      {
        declare(registry) {
          registry.registerMigrations("demo", [{ version: 1, sql: "CREATE TABLE demo (n INTEGER);" }]);
        },
        register({ store }) {
          dir = dirname(store.path);
          expect(statSync(dir).mode & 0o777).toBe(0o700);
          for (const type of effects)
            if (type !== omit) store.registry.registerEffect({ type, class: "once", deadlineMs: 100 });
        },
      },
    ]);
  expect(() => inspect()).not.toThrow();
  expect(existsSync(dir)).toBe(false);
  for (const type of effects) {
    expect(() => inspect(type)).toThrow(reason);
    expect(existsSync(dir)).toBe(false);
  }
});
