// Agent CLI guard: `claude`, `codex`, `agy`, `omp` and `security` must never run from a test.
// Two layers: failing stand-ins first on PATH (catch shells and indirect calls) and wrappers
// around every process-spawning API (catch absolute paths such as /usr/bin/security).
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { field, isObject, patchFunction, replaceBuiltin } from "./replace-module.ts";
import type { ViolationLog } from "./violations.ts";

export const BLOCKED_COMMANDS = ["claude", "codex", "agy", "omp", "security"] as const;

const FIX =
  "Use a fake agent from @talktalk/testkit (scripted fake, fake binary or NDJSON replay) instead of the real CLI";

const writeFileSync = fs.writeFileSync;
const chmodSync = fs.chmodSync;
const mkdirSync = fs.mkdirSync;

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

/** Writes failing stand-ins into `binDir` and puts it first on PATH. */
export function installStandIns(binDir: string, log: ViolationLog): void {
  mkdirSync(binDir, { recursive: true });
  for (const command of BLOCKED_COMMANDS) {
    const file = path.join(binDir, command);
    writeFileSync(
      file,
      [
        "#!/bin/sh",
        `printf 'agent-cli-stand-in\\t%s\\n' "${command} $*" >> ${shellQuote(log.path)}`,
        `echo ${shellQuote(`talktalk test guard [agent-cli-stand-in]: '${command}' was invoked from a test. ${FIX}.`)} >&2`,
        "exit 97",
        "",
      ].join("\n"),
    );
    chmodSync(file, 0o755);
  }
  process.env["PATH"] = `${binDir}${path.delimiter}${process.env["PATH"] ?? ""}`;
}

const isBlocked = (executable: string): boolean =>
  (BLOCKED_COMMANDS as readonly string[]).includes(path.basename(executable));

/** First command word of every segment of a shell command line. */
export function shellCommandWords(commandLine: string): string[] {
  return commandLine
    .split(/[;&|()\n`]+|\$\(/)
    .map(
      (segment) =>
        segment
          .trim()
          .split(/\s+/)
          .find((word) => !/^\w+=/.test(word)) ?? "",
    )
    .filter((word) => word.length > 0)
    .map((word) => word.replace(/^["']|["']$/g, ""));
}

const argv0 = (args: unknown[]): unknown => {
  const first = args[0];
  if (Array.isArray(first)) return first[0];
  const cmd = field(first, "cmd");
  return Array.isArray(cmd) ? cmd[0] : undefined;
};

const hasEnv = (options: unknown): boolean => field(options, "env") !== undefined;

// Bun.spawn without `env` inherits the environment the process STARTED with, not the
// scrubbed process.env (real HOME, credentials, PATH without stand-ins). Always pass it.
const withEnv = (args: unknown[]): unknown[] => {
  const [first, second] = args;
  const env = { ...process.env };
  if (Array.isArray(first)) {
    return hasEnv(second) ? args : [first, { ...(isObject(second) ? second : {}), env }, ...args.slice(2)];
  }
  return hasEnv(first) ? args : [{ ...(isObject(first) ? first : {}), env }, ...args.slice(1)];
};

const usesShell = (options: unknown): boolean => Boolean(field(options, "shell"));

export function installSpawnGuard(binDir: string, log: ViolationLog): void {
  const check = (api: string, executable: unknown, shell: boolean): void => {
    if (typeof executable !== "string") return;
    const words = shell ? shellCommandWords(executable) : [executable];
    for (const word of words) {
      // The stand-ins themselves are allowed to run: they log and fail on their own.
      if (isBlocked(word) && path.dirname(word) !== binDir) {
        throw log.record("agent-cli", `${api}(${executable})`, FIX);
      }
    }
  };

  for (const name of ["spawn", "spawnSync"]) {
    patchFunction(
      Bun,
      name,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          check(`Bun.${name}`, argv0(args), false);
          return original.apply(this, withEnv(args));
        },
    );
  }

  for (const name of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
    patchFunction(
      childProcess,
      name,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          const options = Array.isArray(args[1]) ? args[2] : args[1];
          check(`child_process.${name}`, args[0], usesShell(options));
          return original.apply(this, args);
        },
    );
  }
  for (const name of ["exec", "execSync"]) {
    patchFunction(
      childProcess,
      name,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          check(`child_process.${name}`, args[0], true);
          return original.apply(this, args);
        },
    );
  }

  // Bun.$ resolves bare names through PATH (stand-ins catch them); this catches absolute paths.
  const shell = Bun.$;
  Bun.$ = new Proxy(shell, {
    apply(target, thisArg, args: unknown[]) {
      const strings: unknown = args[0];
      const parts: unknown[] = Array.isArray(strings) ? strings : [];
      const text = parts
        .map((part, index) => `${String(part)}${index + 1 < args.length ? String(args[index + 1]) : ""}`)
        .join("");
      check("Bun.$", text, true);
      return Reflect.apply(target, thisArg, args) as unknown;
    },
  });

  replaceBuiltin(["node:child_process", "child_process"], childProcess);
}
