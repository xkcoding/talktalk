// Child-process fixture for test/guards.test.ts. Each case does one forbidden thing and
// swallows the error, the way buggy product code would; the run must still fail.
import { expect, test } from "bun:test";
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { connect } from "node:net";
import os, { homedir, tmpdir } from "node:os";
import path from "node:path";

import { isolation } from "../../src/index.ts";

const swallow = async (action: () => unknown): Promise<void> => {
  try {
    await action();
  } catch {
    // Deliberately swallowed: the guard must fail the run anyway.
  }
};

const fakeHome = (): string => {
  const home = process.env["TT_GUARD_EXTRA_HOMES"];
  if (home === undefined) throw new Error("TT_GUARD_EXTRA_HOMES is not set");
  return home;
};

// test/roots.test.ts reads `key=<JSON>` lines (JSON keeps paths with spaces intact).
const report = (key: string, value: unknown): void => {
  process.stdout.write(`${key}=${JSON.stringify(value)}\n`);
};

async function readReport(stream: ReadableStream<Uint8Array>, key: string): Promise<unknown> {
  let text = "";
  for await (const chunk of stream) {
    text += new TextDecoder().decode(chunk);
    const line = new RegExp(`^${key}=(.*)\n`, "m").exec(text)?.[1];
    if (line !== undefined) return JSON.parse(line);
  }
  throw new Error(`no ${key} report in: ${text}`);
}

// Prints the isolation root, then waits until the parent kills this process.
const holdRoot = (): Promise<never> => {
  report("root", isolation().root);
  return new Promise(() => {});
};

// Runs TT_NESTED_CASE as a nested run, whose root lands inside ours. A nested holder is left
// running; then this run reports its root and either exits or, with TT_NEST_HOLD=1, holds.
async function nest(): Promise<void> {
  const nested = process.env["TT_NESTED_CASE"] ?? "";
  const child = Bun.spawn([process.execPath, "test", "./guard-cases.fixture.ts"], {
    cwd: import.meta.dir,
    env: { ...process.env, TT_FIXTURE_CASE: nested },
    stdout: nested.startsWith("hold-") ? "pipe" : "ignore",
    stderr: "ignore",
  });
  if (child.stdout instanceof ReadableStream) {
    report("nested", { root: await readReport(child.stdout, "root"), pid: child.pid });
    child.unref();
  } else {
    await child.exited;
  }
  if (process.env["TT_NEST_HOLD"] === "1") await holdRoot();
  report("root", isolation().root);
}

// Documentation-only address (RFC 5737): never routable even if a guard were missing.
const UNROUTABLE = "203.0.113.7";

const CASES: Record<string, () => unknown> = {
  "home-is-temp": () => {
    expect(homedir()).not.toBe(os.userInfo().homedir);
    expect(process.env["HOME"]).toBe(homedir());
    expect(tmpdir().startsWith(path.dirname(homedir()))).toBe(true);
  },
  "env-scrubbed": () => {
    for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "SSH_AUTH_SOCK", "TT_FAKE_TOKEN"]) {
      expect(process.env[name]).toBeUndefined();
      expect(Bun.env[name]).toBeUndefined();
    }
    expect(process.env["TT_FIXTURE_CASE"]).toBe("env-scrubbed");
  },
  "env-scrubbed-subprocess": () => {
    const probe = 'printf "%s|%s" "$ANTHROPIC_API_KEY" "$HOME"';
    expect(Bun.spawnSync(["sh", "-c", probe]).stdout.toString()).toBe(`|${homedir()}`);
    expect(execSync(probe).toString()).toBe(`|${homedir()}`);
  },
  "write-writeFileSync": () => swallow(() => writeFileSync(path.join(fakeHome(), ".claude", "probe"), "x")),
  "write-promises": () => swallow(() => writeFile(path.join(fakeHome(), ".codex", "probe"), "x")),
  "write-bun-write": () => swallow(() => Bun.write(path.join(fakeHome(), ".gemini", "probe"), "x")),
  "write-mkdir-app-support": () =>
    swallow(() => mkdirSync(path.join(fakeHome(), "Library", "Application Support", "Other"), { recursive: true })),
  "write-case-variant": () => swallow(() => writeFileSync(path.join(fakeHome(), ".OMP", "probe"), "x")),
  "write-temp-home-ok": () => writeFileSync(path.join(homedir(), ".claude-like-but-temp"), "x"),
  "agent-bun-spawn": () => swallow(() => Bun.spawnSync(["claude", "--version"])),
  "agent-absolute-security": () => swallow(() => Bun.spawnSync(["/usr/bin/security", "-h"])),
  "agent-exec-shell": () => swallow(() => execSync("echo hi && codex --help")),
  "agent-stand-in": () => swallow(() => Bun.spawnSync(["sh", "-c", "agy --version"])),
  "agent-bun-shell": () => swallow(() => Bun.$`omp --version`.quiet()),
  "network-fetch": () => swallow(() => fetch(`http://${UNROUTABLE}/`)),
  "network-socket": () => swallow(() => connect(80, UNROUTABLE)),
  "network-loopback-ok": async () => {
    using server = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    expect(server.hostname).toBe("127.0.0.1");
    const response = await fetch(`http://127.0.0.1:${server.port}/`);
    expect(await response.text()).toBe("ok");
  },
  "hold-root": holdRoot,
  "hold-root-violation": async () => {
    await swallow(() => Bun.spawnSync(["claude", "--version"]));
    return holdRoot();
  },
  "report-root": () => {
    writeFileSync(path.join(homedir(), "probe"), "x"); // HOME still exists on every --rerun-each run
    report("root", isolation().root);
  },
  "hold-root-competing": () => {
    process.on("SIGTERM", () => {}); // a library's handler that would keep the process alive
    return holdRoot();
  },
  nest,
};

const name = process.env["TT_FIXTURE_CASE"] ?? "";

test(
  `guard case ${name}`,
  async () => {
    const run = CASES[name];
    if (run === undefined) throw new Error(`unknown guard case: ${name}`);
    await run();
  },
  120_000,
);
