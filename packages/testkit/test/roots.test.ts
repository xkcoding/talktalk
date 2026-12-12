// Isolation roots: where a run creates its root, and what happens to it when the run is killed.
// SIGKILL skips every handler, so the next run must reap the root; catchable signals clean up at
// once. Roots of live runs, of runs with violations, and roots holding such nested roots stay.
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { reapCandidate, staleCandidate } from "../src/isolation/roots.ts";

const FIXTURES = path.join(import.meta.dir, "fixtures");

const fixtureRun = (base: string, name: string, extra: Record<string, string> = {}, flags: string[] = []) => ({
  cmd: [process.execPath, "test", ...flags, "./guard-cases.fixture.ts"],
  cwd: FIXTURES,
  env: { ...process.env, ...extra, TMPDIR: base, TT_FIXTURE_CASE: name },
});

/** `key=<JSON>` lines printed by the fixture. */
const parseReports = (text: string): Record<string, unknown> =>
  Object.fromEntries([...text.matchAll(/^(\w+)=(.*)\n/gm)].map(([, name, json]) => [name, JSON.parse(json ?? "null")]));

/** Reports read until `key` appears. */
async function reportsUntil(stream: ReadableStream<Uint8Array>, key: string): Promise<Record<string, unknown>> {
  let text = "";
  for await (const chunk of stream) {
    text += new TextDecoder().decode(chunk);
    const reports = parseReports(text);
    if (key in reports) return reports;
  }
  throw new Error(`the fixture exited without reporting ${key}: ${text}`);
}

/** Starts a fixture run and waits until it reports its root. */
async function start(base: string, name: string, extra: Record<string, string> = {}) {
  const run = fixtureRun(base, name, extra);
  const child = Bun.spawn(run.cmd, { cwd: run.cwd, env: run.env, stdout: "pipe", stderr: "ignore" });
  const reports = await reportsUntil(child.stdout, "root");
  return { child, root: String(reports["root"]), reports };
}

async function kill(child: Bun.Subprocess, signal: NodeJS.Signals): Promise<void> {
  child.kill(signal);
  await child.exited;
}

const newBase = (prefix = "roots-"): string => realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));

/** Runs a fresh fixture in `base`; its startup reaps stale roots there. */
function reapIn(base: string): void {
  const run = fixtureRun(base, "home-is-temp");
  expect(Bun.spawnSync(run.cmd, { cwd: run.cwd, env: run.env }).exitCode).toBe(0);
}

test.each(["roots-", "roots with space-"])("a run creates its isolation root under TMPDIR %p", async (prefix) => {
  const base = newBase(prefix);
  try {
    const { child, root } = await start(base, "hold-root");
    await kill(child, "SIGKILL");
    expect(path.dirname(root)).toBe(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test.each([[[]], [["--rerun-each", "3"]], [["--rerun-each=2"]]])(
  "a run that ends normally removes its root after its last run (flags %p)",
  async (flags) => {
    const base = newBase();
    try {
      const run = fixtureRun(base, "report-root", {}, flags);
      const child = Bun.spawn(run.cmd, { cwd: run.cwd, env: run.env, stdout: "pipe", stderr: "ignore" });
      const { root } = parseReports(await new Response(child.stdout).text());
      expect(await child.exited).toBe(0);
      expect(existsSync(String(root))).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
  30_000,
);

test("a new run reaps roots of SIGKILLed runs and keeps live and violation roots", async () => {
  const base = newBase();
  const killed = await start(base, "hold-root");
  const live = await start(base, "hold-root");
  const violated = await start(base, "hold-root-violation");
  try {
    await kill(killed.child, "SIGKILL");
    await kill(violated.child, "SIGKILL");
    // Past the reaper's grace period, so only ownership decides.
    for (const { root } of [killed, live, violated]) utimesSync(root, 0, 0);

    reapIn(base);

    expect(existsSync(killed.root)).toBe(false);
    expect(existsSync(live.root)).toBe(true);
    expect(existsSync(path.join(violated.root, "violations.log"))).toBe(true);
  } finally {
    await kill(live.child, "SIGKILL");
    rmSync(base, { recursive: true, force: true });
  }
}, 60_000);

test.each([
  ["SIGINT", "hold-root", false],
  ["SIGTERM", "hold-root", false],
  ["SIGHUP", "hold-root", false],
  ["SIGTERM", "hold-root-competing", false],
  ["SIGTERM", "hold-root-violation", true],
] as const)(
  "%s on %s removes the root unless it has violations (kept: %p)",
  async (signal, name, kept) => {
    const base = newBase();
    try {
      const { child, root } = await start(base, name);
      await kill(child, signal);
      expect(child.signalCode).toBe(signal);
      expect(existsSync(root)).toBe(kept);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
  30_000,
);

const nestedRoots = (root: string): string[] =>
  readdirSync(path.join(root, "tmp")).filter((name) => name.startsWith("talktalk-test-"));

test.each([
  ["exit", "agent-bun-spawn"],
  ["exit", "hold-root"],
  ["reap", "agent-bun-spawn"],
  ["reap", "hold-root"],
] as const)(
  "%s keeps the whole root while a nested run (%s) must be kept",
  async (cleanup, nestedCase) => {
    const base = newBase();
    let nestedPid: number | undefined;
    try {
      const hold = cleanup === "reap" ? "1" : "0";
      const { child, root, reports } = await start(base, "nest", { TT_NESTED_CASE: nestedCase, TT_NEST_HOLD: hold });
      const nested = reports["nested"];
      nestedPid = typeof nested === "object" && nested !== null ? Number(Reflect.get(nested, "pid")) : undefined;
      if (cleanup === "exit") {
        expect(await child.exited).toBe(0);
      } else {
        await kill(child, "SIGKILL");
        utimesSync(root, 0, 0);
        reapIn(base);
      }
      expect(existsSync(path.join(root, "owner.json"))).toBe(true);
      expect(nestedRoots(root)).toHaveLength(1);
    } finally {
      if (nestedPid !== undefined) process.kill(nestedPid, "SIGKILL");
      rmSync(base, { recursive: true, force: true });
    }
  },
  60_000,
);

test.each(["symlink", "violation"] as const)(
  "a stale root that turns into a %s after inspection is left alone",
  (change) => {
    const base = newBase();
    try {
      const victim = path.join(base, "victim");
      mkdirSync(victim);
      writeFileSync(path.join(victim, "keep"), "x");
      const name = "talktalk-test-race01";
      const root = path.join(base, name);
      mkdirSync(path.join(root, "home"), { recursive: true });
      const dead = Bun.spawnSync(["true"]).pid;
      writeFileSync(path.join(root, "owner.json"), JSON.stringify({ pid: dead, start: null }));
      utimesSync(root, 0, 0);
      const candidate = staleCandidate(base, name);
      if (candidate === undefined) throw new Error("the stale root was not recognised");

      if (change === "symlink") {
        renameSync(root, path.join(base, "moved"));
        symlinkSync(victim, root);
      } else {
        writeFileSync(path.join(root, "violations.log"), "agent-cli\tlate\n");
      }
      reapCandidate(base, candidate);

      expect(readdirSync(victim)).toEqual(["keep"]);
      expect(existsSync(path.join(root, change === "symlink" ? "keep" : "violations.log"))).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
);
