import { expect, test } from "bun:test";
import { mkdtempSync, existsSync, statSync, mkdirSync, writeFileSync, symlinkSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { digest as binaryDigest } from "../../adapters/codex/schema.ts";
import { git } from "../../dispatch/git.ts";
import { repository } from "../../dispatch/testing.ts";
import { sha256 } from "../evidence.ts";
import { checkBinding, checkCancellation, checkRestart } from "./observations.ts";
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
      binarySha256: binaryDigest(Buffer.from("stand-in")),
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

const candidate = {
  candidateSha: "a".repeat(40),
  headSha: "b".repeat(40),
  dirtyDigest: sha256("tree"),
  targetSha: "c".repeat(40),
};
const passedCheck = (command: string) => ({ command, exit: 0, timedOut: false, denials: 0, phase: "check" });
function proof() {
  const identity = { taskId: "task-a", evidenceRef: "evidence-a", candidate };
  const baseTasksDigest = sha256("base");
  const file = JSON.stringify({
    ...identity,
    status: "pass",
    denials: 0,
    baseTasksDigest,
    history: [[passedCheck("grep -Fxq TT_U1_OK marker.txt"), passedCheck("openspec validate u1-live-marker --strict")]],
  });
  const digest = sha256(file);
  return {
    pinned: candidate,
    task: { ...identity, bundleDigest: digest },
    request: candidate,
    result: { ...identity, outcome: "pass" },
    record: { ...identity, digest },
    file,
    baseTasksDigest,
    candidateRef: candidate.candidateSha,
    targetRef: candidate.targetSha,
  };
}

test("binding compares every source, raw bundle bytes, the two checks and both refs", () => {
  const p = proof();
  expect(checkBinding(p)).toEqual({ pass: true });
  for (const field of ["candidateSha", "headSha", "dirtyDigest", "targetSha"] as const) {
    const changed = { ...candidate, [field]: "do not print" };
    for (const source of ["task", "result", "record"] as const)
      expect(checkBinding({ ...p, [source]: { ...p[source], candidate: changed } })).toEqual({
        pass: false,
        reason: source + "." + field,
      });
    expect(checkBinding({ ...p, request: changed })).toEqual({ pass: false, reason: "request." + field });
  }
  for (const bad of [
    { file: p.file + " " },
    { file: "{" },
    { candidateRef: "" },
    { targetRef: "" },
    { record: { ...p.record, evidenceRef: "other" } },
  ])
    expect(checkBinding({ ...p, ...bad }).pass).toBe(false);
  for (const file of [
    p.file.replace(candidate.headSha, candidate.targetSha),
    p.file.replace('"exit":0', '"exit":1'),
    p.file.replace('"timedOut":false', '"timedOut":true'),
  ]) {
    const digest = sha256(file);
    expect(
      checkBinding({ ...p, file, record: { ...p.record, digest }, task: { ...p.task, bundleDigest: digest } }).pass,
    ).toBe(false);
  }
});

const delivery = (offset: number, type: string) => ({ offset, type, outboxId: "id" + offset, claimEpoch: 1 });
function cancellation() {
  const journal = [delivery(5, "agent.interrupt"), delivery(6, "dispatch.stop")];
  return {
    barrier: 4,
    head: 6,
    journal,
    receipts: journal.map((item) => Object.assign({}, item, { done: true })),
    hostExited: true,
    agentExited: true,
    sendable: 0,
    markerAbsent: true,
  };
}
test("cancellation requires a complete, ordered journal, matching receipts and shutdown", () => {
  const c = cancellation();
  expect(checkCancellation(c)).toEqual({ pass: true });
  for (const type of ["agent.start", "agent.turn", "agent.answer", "tool.response", "retry", "agent.interrupt"]) {
    expect(
      checkCancellation({ ...c, head: 7, journal: [...c.journal, { ...c.journal[0]!, offset: 7, type }] }).pass,
    ).toBe(false);
  }
  for (const bad of [
    { barrier: 3 },
    { head: 7 },
    { journal: c.journal.toReversed() },
    { receipts: c.receipts.slice(1) },
    { receipts: c.receipts.map((r) => Object.assign({}, r, { claimEpoch: 2 })) },
    { hostExited: false },
    { agentExited: false },
    { sendable: 1 },
    { markerAbsent: false },
  ]) {
    expect(checkCancellation({ ...c, ...bad }).pass).toBe(false);
  }
});
function replay() {
  const host = { pid: 40, start: "h" },
    agent = { pid: 41, start: "a" };
  const before = { corePid: 42, bootId: "first", host, agent, pending: "edit", turn: "turn", completed: false };
  return {
    before,
    during: { host, agent },
    after: { ...before, corePid: 43, bootId: "second" },
    starts: 1,
    authenticated: true,
    offset: 3,
    head: 5,
    applied: [4, 5],
  };
}
test("restart requires the same pending edit, live identities and exactly once replay", () => {
  const r = replay();
  expect(checkRestart(r)).toEqual({ pass: true });
  for (const changed of [
    { host: { ...r.after.host, pid: 49 } },
    { agent: { ...r.after.agent, start: "other" } },
    { corePid: 42 },
    { bootId: "first" },
    { pending: "" },
    { turn: "new" },
    { completed: true },
  ])
    expect(checkRestart({ ...r, after: { ...r.after, ...changed } }).pass).toBe(false);
  for (const bad of [
    { before: { ...r.before, completed: true } },
    { during: { ...r.during, host: r.during.agent } },
    { starts: 2 },
    { authenticated: false },
    { applied: [4, 4, 5] },
    { applied: [5] },
    { applied: [4] },
  ])
    expect(checkRestart({ ...r, ...bad }).pass).toBe(false);
});
