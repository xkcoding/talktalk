import { expect, test } from "bun:test";
import { mkdtempSync, existsSync, statSync, mkdirSync, writeFileSync, symlinkSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { digest } from "../../adapters/codex/schema.ts";
import { git } from "../../dispatch/git.ts";
import { repository } from "../../dispatch/testing.ts";
import { checkPins, manifestDigest, freshRoot, checkSockets } from "./pins.ts";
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

test("pin the transitive closure and actual binary without executing it", () => {
  const root = mkdtempSync(join(tmpdir(), "pins-"));
  const file = (p: string, body: string) => {
    const path = join(root, p);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    return path;
  };
  file("apps/core/src/verify/cli/real-lane.ts", 'import "./dep.ts"');
  file("apps/core/src/main.ts", "");
  file("bun.lock", "lock");
  const dep = file("apps/core/src/verify/cli/dep.ts", "export const x=1");
  const exe = file("fixture", "stand-in");
  const adapter = "apps/core/src/adapters/codex/";
  file(adapter + "CODEX_VERSION", "codex-cli test\n");
  file(
    adapter + "generator-manifest.json",
    JSON.stringify({
      version: "codex-cli test",
      source: { realpath: exe, executable: exe },
      binarySha256: digest(Buffer.from("stand-in")),
    }),
  );
  const closure = manifestDigest(root);
  const check = () => checkPins(root, closure, exe);
  expect(check).not.toThrow();
  writeFileSync(dep, "export const x=2");
  expect(check).toThrow("manifest");
  writeFileSync(dep, "export const x=1");
  writeFileSync(exe, "changed");
  expect(check).toThrow("Codex");
  expect(existsSync(join(root, "target"))).toBe(false);
});

test("refuse noncanonical state and measure every socket in bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "state-"));
  expect(freshRoot(root, "a123")).toBe(join(root, "target/u1/a123"));
  expect(existsSync(join(root, "target"))).toBe(false);
  symlinkSync(root, join(root, "target"));
  expect(() => freshRoot(root, "a123")).toThrow("canonical");
  const room = 103 - Buffer.byteLength("/a/c/run/lanes.sock");
  const ok = "/" + "x".repeat(room - 1);
  expect(() => checkSockets(ok)).not.toThrow();
  expect(() => checkSockets(ok + "x")).toThrow("socket");
  expect(() => checkSockets(ok.slice(1) + "测")).toThrow("socket");
});
