// Isolation roots: where a run creates its root, and what happens to it when the run is killed.
// SIGKILL skips every handler, so the next run must reap the root; catchable signals clean up at
// once. Roots of live runs and of runs with violations stay.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const FIXTURES = path.join(import.meta.dir, "fixtures");

const fixtureRun = (base: string, name: string) => ({
  cmd: [process.execPath, "test", "./guard-cases.fixture.ts"],
  cwd: FIXTURES,
  env: { ...process.env, TMPDIR: base, TT_FIXTURE_CASE: name },
});

/** Starts a run that prints its isolation root and then waits to be killed. */
async function holder(base: string, name: string) {
  const run = fixtureRun(base, name);
  const child = Bun.spawn(run.cmd, { cwd: run.cwd, env: run.env, stdout: "pipe", stderr: "ignore" });
  let output = "";
  for await (const chunk of child.stdout) {
    output += new TextDecoder().decode(chunk);
    const root = /root=(\S+)\n/.exec(output)?.[1];
    if (root !== undefined) return { child, root };
  }
  throw new Error(`holder ${name} exited without printing its root: ${output}`);
}

async function kill(child: Bun.Subprocess, signal: NodeJS.Signals): Promise<void> {
  child.kill(signal);
  await child.exited;
}

const newBase = (): string => realpathSync(mkdtempSync(path.join(tmpdir(), "roots-")));

test("a run creates its isolation root under the caller's TMPDIR", async () => {
  const base = newBase();
  try {
    const { child, root } = await holder(base, "hold-root");
    await kill(child, "SIGKILL");
    expect(path.dirname(root)).toBe(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a new run reaps roots of SIGKILLed runs and keeps live and violation roots", async () => {
  const base = newBase();
  const killed = await holder(base, "hold-root");
  const live = await holder(base, "hold-root");
  const violated = await holder(base, "hold-root-violation");
  try {
    await kill(killed.child, "SIGKILL");
    await kill(violated.child, "SIGKILL");
    // Past the reaper's grace period, so only ownership decides.
    for (const { root } of [killed, live, violated]) utimesSync(root, 0, 0);

    const run = fixtureRun(base, "home-is-temp");
    expect(Bun.spawnSync(run.cmd, { cwd: run.cwd, env: run.env }).exitCode).toBe(0);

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
  ["SIGTERM", "hold-root-violation", true],
] as const)(
  "%s on %s removes the root unless it has violations (kept: %p)",
  async (signal, name, kept) => {
    const base = newBase();
    try {
      const { child, root } = await holder(base, name);
      await kill(child, signal);
      expect(child.signalCode).toBe(signal);
      expect(existsSync(root)).toBe(kept);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
  30_000,
);
