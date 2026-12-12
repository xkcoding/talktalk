// Guard self-tests: each isolation guard must fail a run whose code swallows the error.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";

import { isolation, isProtectedPath, protectedRoots } from "../src/index.ts";

const FIXTURES = path.join(import.meta.dir, "fixtures");

// Each case runs with its own TMPDIR, removed afterwards: a case that records violations on
// purpose keeps its root, which would otherwise keep this run's root too (isolation/roots.ts).
function runCase(name: string, env: Record<string, string> = {}) {
  const scratch = mkdtempSync(path.join(tmpdir(), "case-"));
  try {
    const result = Bun.spawnSync([process.execPath, "test", "./guard-cases.fixture.ts"], {
      cwd: FIXTURES,
      env: { ...process.env, ...env, TMPDIR: scratch, TT_FIXTURE_CASE: name },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { exitCode: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe("isolation guards fail the run even when the error is swallowed", () => {
  const fakeHome = mkdtempSync(path.join(tmpdir(), "fake-home-"));
  const cases: [string, string][] = [
    ["write-writeFileSync", "agent-home-write"],
    ["write-promises", "agent-home-write"],
    ["write-bun-write", "agent-home-write"],
    ["write-mkdir-app-support", "agent-home-write"],
    ["write-case-variant", "agent-home-write"],
    ["agent-bun-spawn", "agent-cli"],
    ["agent-absolute-security", "agent-cli"],
    ["agent-exec-shell", "agent-cli"],
    ["agent-stand-in", "agent-cli-stand-in"],
    ["agent-bun-shell", "agent-cli"],
    ["network-fetch", "network"],
    ["network-socket", "network"],
  ];

  test.each(cases)("%s is caught as %s", (name, kind) => {
    const { exitCode, output } = runCase(name, { TT_GUARD_EXTRA_HOMES: fakeHome });
    expect(exitCode).not.toBe(0);
    expect(output).toContain(`  - ${kind}: `);
    expect(output).toContain("isolation violation(s) during this run");
  });

  test("blocked writes never reach the disk", () => {
    for (const entry of [
      ".claude",
      ".codex",
      ".gemini",
      ".OMP",
      path.join("Library", "Application Support", "Other"),
    ]) {
      expect(existsSync(path.join(fakeHome, entry))).toBe(false);
    }
  });
});

describe("isolation lets legitimate test work through", () => {
  const passing = ["home-is-temp", "write-temp-home-ok", "network-loopback-ok"];
  test.each(passing)("%s passes", (name) => {
    const { exitCode, output } = runCase(name);
    expect(output).toContain("1 pass");
    expect(exitCode).toBe(0);
  });

  test("credentials in the parent environment are invisible to tests", () => {
    const secrets = {
      ANTHROPIC_API_KEY: "tt-fake",
      OPENAI_API_KEY: "tt-fake",
      GITHUB_TOKEN: "tt-fake",
      AWS_SECRET_ACCESS_KEY: "tt-fake",
      SSH_AUTH_SOCK: "/tmp/tt-fake.sock",
      TT_FAKE_TOKEN: "tt-fake",
    };
    for (const name of ["env-scrubbed", "env-scrubbed-subprocess"]) {
      const { exitCode, output } = runCase(name, secrets);
      expect(output).toContain("1 pass");
      expect(exitCode).toBe(0);
    }
  });
});

describe("protected roots", () => {
  test("cover the owner's real agent homes and Application Support", () => {
    const realHome = os.userInfo().homedir;
    const roots = isolation().protectedRoots;
    for (const entry of [
      ".claude",
      ".claude.json",
      ".codex",
      ".gemini",
      ".omp",
      ".agents",
      path.join("Library", "Application Support"),
    ]) {
      expect(roots).toContain(path.join(realHome, entry));
    }
  });

  test.each([
    ["/h/.claude/settings.json", true],
    ["/h/.claude", true],
    ["/h/.Codex/x", true], // case-insensitive on every platform (fails closed)
    ["/h/Library/Application Support/Foo/db", true],
    ["/h/.claude-other/x", false],
    ["/h/projects/.claude/settings.json", false],
  ] as const)("%s protected: %p", (target, expected) => {
    expect(isProtectedPath(target, protectedRoots(["/h"]))).toBe(expected);
  });
});
