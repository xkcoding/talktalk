import { test, expect } from "bun:test";
import { mkdtempSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fakePorts } from "../kernel/fakes.ts";
import { runChecks, type SandboxInput } from "./runner.ts";
import { seatbelt } from "./sandbox.ts";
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
  });
