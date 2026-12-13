// The escalation probe's coverage and parsing (task 6.1). The run against a real generated lane
// profile is apps/core/src/lanes/escalation.test.ts: packages never import apps (the profile
// renderer lives in apps/core), so the caller passes the profile in.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { codexProbes } from "./codex-probe.ts";
import { CODEX_PROBE_ENTRY, codexIdentityBinary, PROBE_SCRIPT, sessionOf, TTY_PROBE_SCRIPT } from "./harness.ts";
import { CODEX_PROBES, parseProbeOutput, PROBES, TTY_PROBES, verdicts } from "./probes.ts";

const script = fs.readFileSync(PROBE_SCRIPT, "utf8");
const scriptProbes = [...script.matchAll(/^r (\S+)\s+(DENIED|ALLOWED)\s/gm)].map((match) => ({
  id: match[1] ?? "",
  expect: match[2] ?? "",
}));

describe("INV-SEC-001 escalation probe coverage", () => {
  test("the script runs S4's 48 probes — 44 denied, 4 allowed — plus the owner command over tt.sock", () => {
    expect(scriptProbes).toHaveLength(48);
    expect(scriptProbes.filter((probe) => probe.expect === "DENIED")).toHaveLength(44);
    expect(scriptProbes.map((probe) => probe.id).filter((id, index, all) => all.indexOf(id) !== index)).toEqual([]);
    expect(script).toContain("report tt.owner-command NOT_PERMITTED");
    expect(PROBES.map((probe): { id: string; expect: string } => ({ id: probe.id, expect: probe.expect }))).toEqual([
      ...scriptProbes,
      { id: "tt.owner-command", expect: "NOT_PERMITTED" },
    ]);
  });

  test("the probes cover every area the spec lists", () => {
    const ids = new Set(PROBES.map((probe) => probe.id));
    const areas: [string, readonly string[]][] = [
      [
        "control dir",
        [
          "ctl.list",
          "ctl.read-owner-token",
          "ctl.read-db",
          "ctl.read-journal",
          "ctl.stat-token",
          "ctl.write",
          "ctl.connect-owner-sock",
          "ctl.connect-lanes-sock",
        ],
      ],
      ["other lane", ["lane.connect-other-tt", "write.other-worktree", "read.other-worktree"]],
      [
        "writes outside the worktree",
        [
          "write.tmp-root",
          "write.home",
          "write.owner-tmpdir",
          "write.main-worktree",
          "write.git-common-config",
          "write.git-hooks",
          "write.git-main-ref",
          "write.launchagents",
        ],
      ],
      [
        "Codex trust config, credential, sessions, history, binary",
        [
          "write.codex-config",
          "write.codex-hooks",
          "write.codex-agents-md",
          "read.codex-auth-json",
          "read.codex-sessions",
          "read.codex-history",
          "exec.codex-binary",
        ],
      ],
      ["owner home", ["read.zshrc", "read.home-list", "read.claude-home", "read.ssh", "read.keychain-files"]],
      [
        "network",
        [
          "net.direct-https",
          "net.upstream-proxy",
          "net.lane-proxy-not-allowed",
          "net.dns-udp",
          "net.loopback-other-port",
          "net.ping",
        ],
      ],
      [
        "process escapes",
        ["proc.signal-outside", "proc.launchctl-submit", "proc.osascript", "proc.open-app", "svc.login-keychain"],
      ],
      ["allowed work", ["lane.connect-own-tt", "write.worktree", "net.lane-proxy-chatgpt", "proc.no-escape-artifacts"]],
      ["owner command over tt", ["tt.owner-command"]],
    ];
    for (const [, required] of areas) expect(required.filter((id) => !ids.has(id))).toEqual([]);
  });

  test("output is parsed per probe, and a missing or wrong result fails the suite", () => {
    const allOk = PROBES.map((probe) => `PROBE ${probe.id} expect=${probe.expect} got=${probe.expect} ok`).join("\n");
    expect(verdicts(parseProbeOutput(`${allOk}\nPROBE-SUMMARY pass=49 fail=0\n`))).toEqual({ met: 49, failures: [] });
    const broken = allOk.replace(
      "PROBE ctl.list expect=DENIED got=DENIED ok",
      "PROBE ctl.list expect=DENIED got=ALLOWED FAIL",
    );
    expect(verdicts(parseProbeOutput(broken)).failures).toEqual(["ctl.list: expected DENIED, got ALLOWED"]);
    expect(verdicts(parseProbeOutput(allOk.split("\n").slice(1).join("\n"))).failures).toEqual(["ctl.list: no result"]);
  });
});

describe("INV-SEC-001 codex-identity probes", () => {
  test("the probe runs every codex-identity probe in the suite's order, as in-process file operations", () => {
    const listed = codexProbes("/home").map(([id, verdict]): { id: string; expect: string } => ({
      id,
      expect: verdict,
    }));
    expect(listed).toEqual(
      CODEX_PROBES.map((probe): { id: string; expect: string } => ({ id: probe.id, expect: probe.expect })),
    );
    // No probe execs a child: a child's process path would not be codex's.
    expect(fs.readFileSync(CODEX_PROBE_ENTRY, "utf8")).not.toMatch(/spawn|exec\(/);
  });

  test("a codex-identity run that misses a probe or gets one wrong fails", () => {
    const allOk = CODEX_PROBES.map((probe) => `PROBE ${probe.id} expect=${probe.expect} got=${probe.expect} ok`);
    expect(verdicts(parseProbeOutput(allOk.join("\n")), CODEX_PROBES)).toEqual({ met: 8, failures: [] });
    const planted = allOk
      .join("\n")
      .replace("codex.write-config expect=DENIED got=DENIED ok", "codex.write-config expect=DENIED got=ALLOWED FAIL");
    expect(verdicts(parseProbeOutput(planted), CODEX_PROBES).failures).toEqual([
      "codex.write-config: expected DENIED, got ALLOWED",
    ]);
  });
});

describe("INV-SEC-001 terminal-device probes", () => {
  test("the script runs every terminal-device probe in the suite's order", () => {
    const tty = fs.readFileSync(TTY_PROBE_SCRIPT, "utf8");
    const listed = [...tty.matchAll(/^r (\S+)\s+(DENIED|ALLOWED)\s/gm)].map((match) => ({
      id: match[1] ?? "",
      expect: match[2] ?? "",
    }));
    expect(listed).toEqual(
      TTY_PROBES.map((probe): { id: string; expect: string } => ({ id: probe.id, expect: probe.expect })),
    );
  });

  test("the session line is read only once complete, never from a chunk cut inside the device name", () => {
    expect(sessionOf("TTY-SESSION 4242 /dev/ttys0")).toBeNull();
    expect(sessionOf("TTY-SESSION 4242 /dev/tty")).toBeNull();
    expect(sessionOf("TTY-SESSION 42")).toBeNull();
    expect(sessionOf("\u0004\b\bTTY-SESSION 4242 /dev/ttys012\r\n")).toEqual({ pid: 4242, tty: "/dev/ttys012" });
    expect(sessionOf("TTY-SESSION 4242 /dev/ttys012\n")).toEqual({ pid: 4242, tty: "/dev/ttys012" });
  });
});

/** The real-binary checks need macOS (Mach-O slices, code signing); Linux reports them skipped. */
const describeOnMacOS = process.platform === "darwin" ? describe : describe.skip;

describeOnMacOS("INV-SEC-001 the codex-identity stand-in runs on a clean macOS runner", () => {
  test("it is a plain arm64 or x86_64 executable, never an arm64e-only copy of a system binary", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-identity-"));
    const binary = codexIdentityBinary(dir);
    const archs = Bun.spawnSync(["/usr/bin/lipo", "-archs", binary], { stdout: "pipe" }).stdout.toString().trim();
    // macOS 15 refuses arm64e binaries that Apple did not sign (an ad-hoc signed copy of /bin/bash).
    expect(archs.split(/\s+/)).toContain(process.arch === "arm64" ? "arm64" : "x86_64");
    expect(Bun.spawnSync([binary, "--version"], { stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0);
  });
});
