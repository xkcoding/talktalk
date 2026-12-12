// Isolation roots: where a run creates its root, and what happens to it when the run is killed.
import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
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
