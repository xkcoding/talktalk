import { tmpdir } from "node:os";

export function run(cwd: string, cmd: string[], extra: Record<string, string> = {}) {
  const r = Bun.spawnSync(cmd, {
    cwd,
    env: {
      PATH: process.env["PATH"],
      LANG: "C",
      TMPDIR: tmpdir(),
      GIT_TERMINAL_PROMPT: "0",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...extra,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { ok: r.exitCode === 0, bytes: r.stdout, output: r.stdout.toString() + r.stderr.toString() };
}
export function git(cwd: string, args: string[], env?: Record<string, string>) {
  const result = run(cwd, ["git", "-c", "core.fsmonitor=false", ...args], env);
  if (!result.ok) throw new Error("Git command failed: " + args[0]);
  return result.bytes;
}
