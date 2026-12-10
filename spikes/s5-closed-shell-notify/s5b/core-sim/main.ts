// Stand-in for the compiled Bun core. Execs the nested notifier directly by path (no `open`, no
// LaunchServices launch), like C15's poster will. argv: <notifierExecutable> <mode> [notifier args...]
// Prints one JSON line with exit code, stdout and elapsed ms.
import { spawn } from "bun";

const [exe, ...rest] = process.argv.slice(2);
if (!exe) {
  console.error("usage: core-sim <notifier executable> <mode> [args...]");
  process.exit(2);
}
const t0 = Date.now();
const p = spawn([exe, ...rest], { stdout: "pipe", stderr: "pipe", env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "" } });
const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
await p.exited;
console.log(JSON.stringify({ spawned: exe, args: rest, exit: p.exitCode, ms: Date.now() - t0, stdout: out.trim().split("\n").slice(-3), stderrLast: err.trim().split("\n").slice(-1)[0] ?? "" }));
