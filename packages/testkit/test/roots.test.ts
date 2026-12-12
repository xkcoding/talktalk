// Isolation roots: where a run creates its root, and how later runs reap roots of ended runs.
// A run never removes its own root; the next run removes it once the owner is gone. Roots of live
// runs, of runs with violations, and roots holding such nested roots stay.
import { expect, test } from "bun:test";
import {
  chmodSync,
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

import { createRoot, reapCandidate, staleCandidate } from "../src/isolation/roots.ts";

const FIXTURES = path.join(import.meta.dir, "fixtures");

const fixtureRun = (base: string, name: string, extra: Record<string, string> = {}) => ({
  cmd: [process.execPath, "test", "./guard-cases.fixture.ts"],
  cwd: FIXTURES,
  env: { ...process.env, ...extra, TMPDIR: base, TT_FIXTURE_CASE: name },
});

/** `key=<JSON>` lines printed by the fixture, read until `key` appears. */
async function reportsUntil(stream: ReadableStream<Uint8Array>, key: string): Promise<Record<string, unknown>> {
  let text = "";
  for await (const chunk of stream) {
    text += new TextDecoder().decode(chunk);
    const reports = Object.fromEntries(
      [...text.matchAll(/^(\w+)=(.*)\n/gm)].map(([, name, json]) => [name, JSON.parse(json ?? "null")]),
    );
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

async function kill(child: Bun.Subprocess): Promise<void> {
  child.kill("SIGKILL");
  await child.exited;
}

const newBase = (prefix = "roots-"): string => realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));

/** Runs a fresh fixture in `base`: its startup reaps stale roots there; it exits once that reap has ended. */
function reapIn(base: string): void {
  const run = fixtureRun(base, "await-reap");
  expect(Bun.spawnSync(run.cmd, { cwd: run.cwd, env: run.env }).exitCode).toBe(0);
}

/** A marked root of a dead owner, past the grace period. */
function staleRoot(base: string, name: string): string {
  const root = path.join(base, name);
  mkdirSync(path.join(root, "home"), { recursive: true });
  writeFileSync(path.join(root, "owner.json"), JSON.stringify({ pid: Bun.spawnSync(["true"]).pid, start: null }));
  utimesSync(root, 0, 0);
  return root;
}

/** Creates empty files `<prefix>1` .. `<prefix><count>` in `dir` (one shell, not thousands of guarded writes). */
function touchMany(dir: string, prefix: string, count: number): void {
  const script = 'cd "$1" && i=1 && while [ "$i" -le "$3" ]; do : > "$2$i"; i=$((i + 1)); done';
  expect(Bun.spawnSync(["sh", "-c", script, "sh", dir, prefix, String(count)]).exitCode).toBe(0);
}

const reapDirs = (base: string): string[] => readdirSync(base).filter((name) => name.startsWith("talktalk-reap-"));

function inBase(body: (base: string) => Promise<void> | void, prefix?: string): () => Promise<void> {
  return async () => {
    const base = newBase(prefix);
    try {
      await body(base);
    } finally {
      Bun.spawnSync(["chmod", "-R", "u+rwx", base]);
      rmSync(base, { recursive: true, force: true });
    }
  };
}

test.each(["roots-", "roots with space-"])("a run creates its isolation root under TMPDIR %p", (prefix) =>
  inBase(async (base) => {
    const { child, root } = await start(base, "hold-root");
    await kill(child);
    expect(path.dirname(root)).toBe(base);
  }, prefix)(),
);

test(
  "the next run reaps roots of killed and ended runs and keeps live and violation roots",
  inBase(async (base) => {
    const killed = await start(base, "hold-root");
    const ended = await start(base, "report-root");
    const live = await start(base, "hold-root");
    const violated = await start(base, "hold-root-violation");
    try {
      await kill(killed.child);
      await kill(violated.child);
      expect(await ended.child.exited).toBe(0);
      expect(existsSync(ended.root)).toBe(true); // a run leaves its root to the next run
      for (const { root } of [killed, ended, live, violated]) utimesSync(root, 0, 0); // past the grace period

      reapIn(base);

      expect(existsSync(killed.root)).toBe(false);
      expect(existsSync(ended.root)).toBe(false);
      expect(existsSync(live.root)).toBe(true);
      expect(existsSync(path.join(violated.root, "violations.log"))).toBe(true);
    } finally {
      await kill(live.child);
    }
  }),
  60_000,
);

test.each([
  ["agent-bun-spawn", true],
  ["hold-root", true],
  ["report-root", false],
] as const)(
  "a stale root holding a nested run (%s) is kept whole: %p",
  (nestedCase, kept) =>
    inBase(async (base) => {
      let nestedPid: number | undefined;
      try {
        const { child, root, reports } = await start(base, "nest", { TT_NESTED_CASE: nestedCase, TT_NEST_HOLD: "1" });
        const nested = reports["nested"];
        nestedPid = typeof nested === "object" && nested !== null ? Number(Reflect.get(nested, "pid")) : undefined;
        await kill(child);
        utimesSync(root, 0, 0);
        reapIn(base);
        expect(existsSync(path.join(root, "owner.json"))).toBe(kept);
      } finally {
        if (nestedPid !== undefined) process.kill(nestedPid, "SIGKILL");
      }
    })(),
  60_000,
);

test.each(["symlink", "violation"] as const)("a stale root that turns into a %s after inspection is kept", (change) =>
  inBase(async (base) => {
    const victim = path.join(base, "victim");
    mkdirSync(victim);
    writeFileSync(path.join(victim, "keep"), "x");
    const name = "talktalk-test-race01";
    const root = staleRoot(base, name);
    const candidate = staleCandidate(base, name);
    if (candidate === undefined) throw new Error("the stale root was not recognised");

    if (change === "symlink") {
      renameSync(root, path.join(base, "moved"));
      symlinkSync(victim, root);
    } else {
      writeFileSync(path.join(root, "violations.log"), "agent-cli\tlate\n");
    }
    await reapCandidate(base, candidate);

    expect(readdirSync(victim)).toEqual(["keep"]);
    expect(existsSync(path.join(root, change === "symlink" ? "keep" : "violations.log"))).toBe(true);
  })(),
);

test(
  "reaping replaces no existing directory",
  inBase(async (base) => {
    const name = "talktalk-test-clash1";
    const root = staleRoot(base, name);
    const bystander = path.join(base, `${name}.reap-${process.pid}`); // the old, predictable target
    mkdirSync(bystander);
    const candidate = staleCandidate(base, name);
    if (candidate === undefined) throw new Error("the stale root was not recognised");
    await reapCandidate(base, candidate);
    expect(existsSync(root)).toBe(false);
    expect(existsSync(bystander)).toBe(true);
  }),
);

test(
  "a root with more children than fit in one argument list is reaped",
  inBase(async (base) => {
    const name = "talktalk-test-wide01";
    const root = staleRoot(base, name);
    touchMany(root, "f".repeat(240), 4000); // about 1.4 MB of paths; ARG_MAX is 1 MB on macOS
    utimesSync(root, 0, 0);
    const candidate = staleCandidate(base, name);
    if (candidate === undefined) throw new Error("the stale root was not recognised");
    await reapCandidate(base, candidate);
    expect(readdirSync(base)).toEqual([]); // not merely renamed aside
  }),
  180_000,
);

test(
  "a stale root listed after thousands of other entries is reached",
  inBase((base) => {
    touchMany(base, "zz-", 6000);
    const root = staleRoot(base, "talktalk-test-last"); // listed after entry 4096 on APFS
    reapIn(base);
    expect(existsSync(root)).toBe(false);
  }),
  180_000,
);

test(
  "only empty leftover reap directories named by mkdtemp go; other contents stay",
  inBase((base) => {
    const dirs = {
      empty: path.join(base, "talktalk-reap-aaaaaa"),
      withContents: path.join(base, "talktalk-reap-bbbbbb"),
      otherName: path.join(base, "talktalk-reap-old-backup"),
      kept: path.join(base, "talktalk-kept-dddddd"),
    };
    mkdirSync(dirs.empty);
    mkdirSync(path.join(dirs.withContents, "talktalk-test-x", "home"), { recursive: true });
    writeFileSync(path.join(dirs.withContents, "validated"), "");
    mkdirSync(dirs.otherName);
    mkdirSync(path.join(dirs.kept, "talktalk-test-z"), { recursive: true });
    for (const dir of Object.values(dirs)) utimesSync(dir, 0, 0);

    reapIn(base);

    expect(Object.values(dirs).map((dir) => existsSync(dir))).toEqual([false, true, true, true]);
  }),
);

test(
  "one run removes at most 16 leftovers and roots together",
  inBase((base) => {
    for (let i = 0; i < 20; i++) {
      const leftover = path.join(base, `talktalk-reap-lft${String(i).padStart(3, "0")}`);
      mkdirSync(leftover);
      utimesSync(leftover, 0, 0);
    }
    for (let i = 0; i < 4; i++) staleRoot(base, `talktalk-test-cap${String(i).padStart(3, "0")}`);

    reapIn(base);

    const left = readdirSync(base).filter((name) => /^talktalk-(reap-lft|test-cap)/.test(name));
    expect(left).toHaveLength(20 + 4 - 16);
  }),
);

test(
  "an interrupted delete keeps every marker and a later run resumes it to the end",
  inBase(async (base) => {
    const name = "talktalk-test-int001";
    const root = staleRoot(base, name);
    const nested = path.join("tmp", "talktalk-test-nest01"); // a child run's root
    mkdirSync(path.join(root, nested, "blocked"), { recursive: true });
    writeFileSync(
      path.join(root, nested, "owner.json"),
      JSON.stringify({ pid: Bun.spawnSync(["true"]).pid, start: null }),
    );
    writeFileSync(path.join(root, nested, "blocked", "file"), "");
    chmodSync(path.join(root, nested, "blocked"), 0o500); // the delete stops here, as a killed one would
    utimesSync(root, 0, 0);
    const candidate = staleCandidate(base, name);
    if (candidate === undefined) throw new Error("the stale root was not recognised");
    const result = await reapCandidate(base, candidate);

    const left = reapDirs(base); // claimed, then stopped part-way, and the worker says so
    const moved = path.join(base, left[0] ?? "-", name);
    const markers = [moved, path.join(moved, nested)].map((dir) => existsSync(path.join(dir, "owner.json")));
    expect([result, left.length, ...markers]).toEqual([{ worker: "exited", exitCode: 1 }, 1, true, true]);

    chmodSync(path.join(moved, nested, "blocked"), 0o700);
    for (const dir of [moved, path.dirname(moved)]) utimesSync(dir, 0, 0);
    reapIn(base);

    expect(reapDirs(base)).toEqual([]);
  }),
);

test(
  "a leftover reap directory holding one dead root is deleted by the next run",
  inBase(async (base) => {
    const leftover = path.join(base, "talktalk-reap-left01");
    mkdirSync(leftover);
    staleRoot(leftover, "talktalk-test-half01");
    utimesSync(leftover, 0, 0);

    reapIn(base);

    expect(reapDirs(base)).toEqual([]);
  }),
);

test.each([
  ["an extra entry", (root: string) => writeFileSync(path.join(path.dirname(root), "extra"), "")],
  [
    "a live owner",
    (root: string) => writeFileSync(path.join(root, "owner.json"), JSON.stringify({ pid: process.pid, start: null })),
  ],
  [
    "a nested violations.log",
    (root: string) => {
      mkdirSync(path.join(root, "home", "tmp"));
      writeFileSync(path.join(root, "home", "tmp", "violations.log"), "agent-cli\tlate\n");
    },
  ],
])("a leftover reap directory with %s is kept", (_, change) =>
  inBase(async (base) => {
    const leftover = path.join(base, "talktalk-reap-keep01");
    mkdirSync(leftover);
    const root = staleRoot(leftover, "talktalk-test-keep01");
    change(root);
    for (const dir of [root, leftover]) utimesSync(dir, 0, 0);

    reapIn(base);

    expect(existsSync(path.join(root, "owner.json"))).toBe(true);
  })(),
);

test(
  "a reap worker that cannot be launched is reported, not swallowed",
  inBase(async (base) => {
    staleRoot(base, "talktalk-test-nolaunch");
    const real = process.execPath;
    process.execPath = path.join(base, "missing-bun");
    const started = ((): ReturnType<typeof createRoot> => {
      try {
        return createRoot(base);
      } finally {
        process.execPath = real;
      }
    })();

    expect(await started.reaped).toMatchObject({ worker: "failed" });
  }),
);
