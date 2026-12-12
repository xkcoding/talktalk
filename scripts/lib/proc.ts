// Process helpers for the gate scripts.
import { existsSync } from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dir, "../..");

export interface RunResult {
  readonly exitCode: number;
  readonly output: string;
  readonly missing: boolean;
}

/**
 * PATH for every gate command: rustup's proxies first, so `cargo` honours rust-toolchain.toml
 * even when another cargo (e.g. Homebrew's) comes earlier on PATH.
 */
export function gateEnv(): Record<string, string | undefined> {
  const rustup = Bun.which("rustup");
  const pathValue = process.env["PATH"] ?? "";
  return { ...process.env, PATH: rustup === null ? pathValue : `${path.dirname(rustup)}${path.delimiter}${pathValue}` };
}

export async function run(
  argv: readonly string[],
  options: { cwd?: string; env?: Readonly<Record<string, string>> } = {},
): Promise<RunResult> {
  const env = { ...gateEnv(), ...options.env };
  const [command = "", ...args] = argv;
  const executable = command.includes("/") ? command : Bun.which(command, { PATH: env["PATH"] ?? "" });
  if (executable === null) {
    return { exitCode: 127, output: `command not found: ${command}`, missing: true };
  }
  const child = Bun.spawn([executable, ...args], {
    cwd: options.cwd ?? ROOT,
    env: { ...env, FORCE_COLOR: "0", NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, output: `${stdout}${stderr}`.trim(), missing: false };
}

/**
 * Tracked + untracked files (respecting .gitignore) matching git pathspecs. Never glob the tree:
 * that walks node_modules/ and target/ (gigabytes).
 */
export async function repoFiles(pathspecs: readonly string[]): Promise<string[]> {
  const files = await gitLines(["ls-files", "--cached", "--others", "--exclude-standard", "--", ...pathspecs]);
  return files.filter((file) => existsSync(path.join(ROOT, file)));
}

/** `git` output lines (empty on error). */
export async function gitLines(args: readonly string[]): Promise<string[]> {
  const result = await run(["git", ...args]);
  if (result.exitCode !== 0) return [];
  return result.output.split("\n").filter((line) => line.length > 0);
}
