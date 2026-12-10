// Stand-in for the Bun core. Run as a classic LaunchAgent; on start it posts through each path in turn.
// argv: <out.jsonl> <mode: b|d-open|d-exec>... <appPath>
import { spawn } from "bun";
const [out, mode, app] = process.argv.slice(2);
const t0 = Date.now();
const t0file = `/tmp/s5-core-t0-${process.pid}`;
await Bun.write(t0file, String(t0));
const args = ["post", "--id", `core-${mode}-${t0}`, "--title", "S5 from core", "--body", mode, "--t0", t0file];
const argv = mode === "d-exec" ? [`${app}/Contents/MacOS/s5app`, ...args] : ["/usr/bin/open", "-n", "-g", "-j", "--stdout", out, "--stderr", out, app, "--args", ...args];
const p = spawn(argv, { stdout: mode === "d-exec" ? Bun.file(out) : "ignore", stderr: "ignore" });
await p.exited;
console.log(JSON.stringify({ spawned: argv[0], exit: p.exitCode, ms: Date.now() - t0 }));
