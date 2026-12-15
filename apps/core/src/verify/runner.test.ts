import { test, expect } from "bun:test";
import { readFileSync, mkdtempSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { repository } from "../dispatch/testing.ts";
import { fakePorts } from "../kernel/fakes.ts";
import { attempts, classify } from "./classify.ts";
import { noHooks } from "./hooks.ts";
import { runChecks, type SandboxInput } from "./runner.ts";
import { seatbelt, denialReport } from "./sandbox.ts";
import { verifyDirectories } from "./verify-dir.ts";
const config = { timeoutMs: 5000, prepare: "install", registries: ["registry.invalid"] };
const workspace = { dir: "/work", temp: "/temp" };
test("prepare alone sees registries, failures stop checks, environment is explicit", async () => {
  const calls: SandboxInput[] = [];
  const run = (exit: number) =>
    runChecks(
      fakePorts(1),
      (input) => {
        calls.push(input);
        return Promise.resolve({ exit, output: "", denials: exit });
      },
      workspace,
      config,
      ["tsc", "tsc"],
      new AbortController().signal,
    );
  expect((await run(1)).map((r) => r.denials)).toEqual([1]);
  await run(0);
  expect(calls.map((c) => [c.phase, c.registries])).toEqual([
    ["prepare", config.registries],
    ["prepare", config.registries],
    ["check", []],
  ]);
  expect(Object.keys(calls[2]?.env ?? {}).toSorted()).toEqual([
    "CI",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_NOSYSTEM",
    "HOME",
    "LANG",
    "OPENSPEC_TELEMETRY",
    "PATH",
    "TMPDIR",
  ]);
});
test("the scheduler aborts the process at the deadline", async () => {
  const ports = fakePorts(1);
  const seen: AbortSignal[] = [];
  const run = runChecks(
    ports,
    (input) => {
      seen.push(input.signal);
      return new Promise(() => {});
    },
    workspace,
    config,
    ["tsc"],
    new AbortController().signal,
  );
  ports.time.advance(5000);
  expect(await run).toMatchObject([{ timedOut: true, durationMs: 5000, exit: null }]);
  expect(seen[0]?.aborted).toBe(true);
});
const make = () => realpathSync(mkdtempSync(join(tmpdir(), "probe-")));
if (process.env["TT_REAL_SANDBOX"] === "1")
  test("INV-VERIFY-001 real Seatbelt isolates network, control and writes", async () => {
    const control = make(),
      dir = make(),
      temp = make(),
      outside = join(make(), "denied");
    writeFileSync(join(control, "sentinel"), "private");
    const ports = fakePorts(1);
    const sandbox = seatbelt(control, ports.scheduler);
    const proxy = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(socket) {
          socket.end();
        },
      },
    });
    try {
      const run = (cmd: string) =>
        sandbox({
          dir,
          temp,
          env: { PATH: "/usr/bin:/bin", HOME: temp, TMPDIR: temp },
          phase: "check",
          registries: [],
          signal: new AbortController().signal,
          argv: ["/bin/sh", "-c", cmd],
        });
      expect(await run('echo ok > local && echo ok > "$TMPDIR/test" && cat local')).toMatchObject({
        exit: 0,
        output: "ok\n",
      });
      for (const cmd of [
        "cat '" + control + "/sentinel'",
        "echo bad > '" + outside + "'",
        "/usr/bin/nc -vz 127.0.0.1 " + proxy.port,
      ]) {
        const result = await run(cmd);
        expect(result.exit).toBeGreaterThan(0);
        expect(result.denials).toBeGreaterThan(0);
        expect(result.output).not.toContain("private\n");
      }
      expect(existsSync(outside)).toBe(false);
    } finally {
      proxy.stop(true);
    }
  }, 30000);

if (process.env["TT_REAL_SANDBOX"] === "1")
  test("Seatbelt runs git diff with read-only checkout metadata", async () => {
    const { repo, baseSha } = await repository();
    const checkout = await verifyDirectories(repo, repo + "-verify").checkout(baseSha);
    const ports = fakePorts(1);
    try {
      const sandbox = seatbelt(make(), ports.scheduler);
      const diff = () =>
        runChecks(
          ports,
          sandbox,
          checkout,
          { timeoutMs: 5000 },
          ["git diff --exit-code"],
          new AbortController().signal,
        );
      expect(await diff()).toMatchObject([{ exit: 0, denials: 0 }]);
      writeFileSync(join(checkout.dir, "openspec/changes/example/tasks.md"), "modified");
      expect(await diff()).toMatchObject([{ exit: 1, denials: 0 }]);
      const denied = await sandbox({
        ...checkout,
        phase: "check",
        registries: [],
        env: { PATH: "/usr/bin:/bin" },
        signal: new AbortController().signal,
        argv: ["/bin/sh", "-c", 'echo x > "' + checkout.gitAccess.metadata + '/test-write"'],
      });
      expect(denied.denials).toBeGreaterThan(0);
    } finally {
      await checkout.dispose();
    }
  }, 30000);

if (process.env["TT_REAL_SANDBOX"] === "1")
  test.each([
    ["echo 'permission denied'; exit 0", "pass"],
    ["echo 'Operation not permitted'; exit 1", "code_fail"],
    ["echo 'sandbox-exec: permission denied' >&2; exit 127", "code_fail"],
  ] as const)(
    "candidate output cannot report sandbox violations: %s",
    async (command, outcome) => {
      const result = await seatbelt(
        make(),
        fakePorts(1).scheduler,
      )({
        dir: make(),
        temp: make(),
        env: { PATH: "/usr/bin:/bin" },
        phase: "check",
        registries: [],
        signal: new AbortController().signal,
        argv: ["/bin/sh", "-c", command],
      });
      expect(classify([{ ...result, command, phase: "check", durationMs: 1, timedOut: false }])).toBe(outcome);
      expect(result.denials).toBe(0);
    },
    15000,
  );

if (process.env["TT_REAL_SANDBOX"] === "1")
  test.each([
    ["cat /Library/Preferences/.GlobalPreferences.plist; exit 1", "code_fail"],
    ["touch /Users/Shared/x; exit 1", "code_fail"],
    ["cat /Library/Preferences/.GlobalPreferences.plist; exit 0", "pass"],
  ] as const)(
    "real candidate denial keeps exit verdict: %s",
    async (command, outcome) => {
      const result = await seatbelt(
        make(),
        fakePorts(1).scheduler,
      )({
        dir: make(),
        temp: make(),
        env: { PATH: "/usr/bin:/bin" },
        phase: "check",
        registries: [],
        signal: new AbortController().signal,
        argv: ["/bin/sh", "-c", command],
      });
      expect(result.denials).toBeGreaterThan(0);
      const verdict = await attempts(async () => [
        { ...result, command, phase: "check", durationMs: 1, timedOut: false },
      ]);
      expect(verdict.outcome).toBe(outcome);
      expect(verdict.history).toHaveLength(1);
      expect(result).toMatchObject({ notices: ["sandbox_denials"] });
    },
    15000,
  );

const needs = { git: "/toolchain/git", temp: "/private/tmp/check", proxyPort: 9123 };
const logReport = (action: string) => ({
  stdout: new Response(JSON.stringify({ eventMessage: "Sandbox: tool(42) deny(1) " + action + "\nttverify42" }) + "\n")
    .body!,
  exited: Promise.resolve(0),
  signalCode: null,
});
test.each([
  ["file-read-data /toolchain/git", "infra_fail"],
  ["file-write-data /toolchain/git", "code_fail"],
  ["file-read-data /toolchain/git-other", "code_fail"],
  ["file-read-data /private/tmp/check", "infra_fail"],
  ["file-read-data /private/tmp/check/other", "code_fail"],
  ["network-outbound remote:127.0.0.1:9123", "infra_fail"],
  ["network-outbound remote:127.0.0.1:9124", "code_fail"],
  ["network-outbound remote:*:9123", "code_fail"],
] as const)("denial policy matches exact verifier need: %s", async (action, outcome) => {
  const result = await denialReport(() => logReport(action), "ttverify42", needs);
  expect(result.denials).toBe(1);
  expect(
    classify([{ ...result, exit: 1, command: "tsc", output: "", phase: "check", durationMs: 1, timedOut: false }]),
  ).toBe(outcome);
});

test.each(["nonzero", "timeout", "truncated"] as const)(
  "log show %s leaves the denial count unavailable",
  async (failure) => {
    const log = {
      ...logReport("file-read-data /toolchain/git"),
      exited: Promise.resolve(failure === "nonzero" ? 1 : 0),
      signalCode: failure === "timeout" ? ("SIGKILL" as const) : null,
      ...(failure === "truncated" ? { stdout: new Response("{").body! } : {}),
    };
    const result = await denialReport(() => log, "ttverify42", needs);
    expect(result.denials).toBeNull();
    expect(result).toMatchObject({ notices: ["denial_count_unavailable"] });
    for (const exit of [0, 1])
      expect(
        classify([{ ...result, exit, command: "tsc", output: "", phase: "check", durationMs: 1, timedOut: false }]),
      ).toBe(exit ? "code_fail" : "pass");
  },
);

test("log launch failure preserves independent proxy observations", async () => {
  const result = await denialReport(
    () => {
      throw Error("log unavailable");
    },
    "ttverify42",
    needs,
    2,
  );
  expect(result).toEqual({
    denials: null,
    observedDenials: 2,
    infrastructure: false,
    notices: ["sandbox_denials", "denial_count_unavailable"],
  });
});

if (process.env["TT_REAL_SANDBOX"] === "1")
  test("Seatbelt reports the live check child once before completion", async () => {
    const dir = make();
    const marker = join(dir, "finished");
    const starts: number[] = [];
    const result = await seatbelt(
      make(),
      fakePorts(1).scheduler,
    )({
      dir,
      temp: make(),
      env: { PATH: "/usr/bin:/bin" },
      phase: "check",
      registries: [],
      signal: new AbortController().signal,
      // Only the check workload delays its write. The test synchronizes on start and exit.
      argv: ["/bin/sh", "-c", "sleep 0.2 && echo $$ > finished"],
      onStart(pid) {
        process.kill(pid, 0);
        expect(existsSync(marker)).toBe(false);
        starts.push(pid);
      },
    });
    expect(starts).toHaveLength(1);
    expect(result.exit).toBe(0);
    expect(readFileSync(marker, "utf8").trim()).toBe(String(starts[0]));
  }, 15000);

test("only the two checks report starts after prepare", async () => {
  const starts: string[] = [];
  const argumentsSeen: unknown[][] = [];
  let command = "";
  await runChecks(
    fakePorts(1),
    async (input) => {
      command = input.argv[2]!;
      input.onStart?.(42);
      return { exit: 0, output: "", denials: 0 };
    },
    workspace,
    config,
    ["tsc", "git diff --exit-code"],
    new AbortController().signal,
    {
      ...noHooks,
      checkStarted(...args: unknown[]) {
        starts.push(command);
        argumentsSeen.push(args);
      },
    },
  );
  expect(starts).toEqual(["tsc", "git diff --exit-code"]);
  expect(argumentsSeen).toEqual([[], []]);
});
