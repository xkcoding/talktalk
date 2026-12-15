// A small stdio agent for lane-host tests: reads JSON commands on stdin, writes JSON lines on
// stdout. With `--recv-log <file>` it records stdin through EOF. `spawn` starts grandchildren (optionally in a
// new session, i.e. another process group, or ignoring SIGTERM) for the command tree tests.
//   {"cmd":"emit","lines":[...]}  print each line      {"cmd":"env"}  print its environment
//   {"cmd":"spawn","newGroup":b,"ignoreTerm":b}  start a grandchild
//   {"cmd":"daemonize"}  start a double-fork intermediate (testing/daemon.ts) whose sleeper calls
//                        setsid; prints {"daemon": sleeper, "intermediate": pid}
//   {"cmd":"release"}    let the intermediate exit (the sleeper is orphaned); prints {"released"}
//   {"cmd":"forker","log":file}  a shell that ignores SIGTERM and keeps starting sleepers (which
//                        inherit that), appending each pid to `file`; prints {"forker": pid}
//   {"cmd":"exit","code":n}  exit with n                anything else  print {"got": <line>}
// argv: `--emit <n>` prints n numbered lines at start; `--later <ms> <n>` prints n lines after ms.

import { appendFileSync } from "node:fs";

import { DAEMON_ENTRY } from "./daemon.ts";

/** Path of this entrypoint, for the parent's spawn. */
export const FAKE_AGENT_ENTRY = import.meta.path;

/** A sleeper that ignores SIGTERM (an ignored signal stays ignored across exec). */
const IGNORE_TERM = ["/bin/sh", "-c", "trap '' TERM; exec /bin/sleep 600"];

async function daemonize(intermediates: Bun.Subprocess<"pipe", "pipe", "ignore">[]): Promise<void> {
  const intermediate = Bun.spawn([process.execPath, DAEMON_ENTRY], { stdio: ["pipe", "pipe", "ignore"], env: {} });
  intermediates.push(intermediate);
  const reader = intermediate.stdout.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  out({ daemon: Number(text.trim()), intermediate: intermediate.pid });
}

async function release(intermediates: Bun.Subprocess<"pipe", "pipe", "ignore">[]): Promise<void> {
  const intermediate = intermediates.shift();
  if (intermediate === undefined) return;
  void intermediate.stdin.write("go\n");
  await intermediate.stdin.end();
  await intermediate.exited;
  out({ released: intermediate.pid });
}

type Obj = Readonly<Record<string, unknown>>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);

function parse(line: string): Obj | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isObj(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const out = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

async function main(): Promise<void> {
  const logAt = process.argv.indexOf("--recv-log");
  const log = logAt === -1 ? undefined : process.argv[logAt + 1];
  const emitAt = process.argv.indexOf("--emit");
  const count = emitAt === -1 ? 0 : Number(process.argv[emitAt + 1] ?? 0);
  out({ ready: process.pid });
  const laterAt = process.argv.indexOf("--later");
  if (laterAt !== -1) {
    const [ms, n] = [Number(process.argv[laterAt + 1] ?? 0), Number(process.argv[laterAt + 2] ?? 0)];
    setTimeout(() => {
      for (let k = 0; k < n; k += 1) out({ later: k });
    }, ms);
  }
  for (let n = 0; n < count; n += 1) out({ n });
  const children: Bun.Subprocess[] = [];
  const intermediates: Bun.Subprocess<"pipe", "pipe", "ignore">[] = [];
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (log !== undefined) appendFileSync(log, `${line}\n`);
      const command = parse(line);
      if (command?.["cmd"] === "emit" && Array.isArray(command["lines"])) {
        for (const text of command["lines"]) process.stdout.write(`${String(text)}\n`);
      } else if (command?.["cmd"] === "env") out({ env: process.env, argv: process.argv.slice(2), cwd: process.cwd() });
      else if (command?.["cmd"] === "spawn") {
        const child = Bun.spawn(command["ignoreTerm"] === true ? IGNORE_TERM : ["/bin/sleep", "600"], {
          detached: command["newGroup"] === true,
          stdio: ["ignore", "ignore", "ignore"],
          env: {},
        });
        children.push(child);
        void child.exited.then(() => out({ reaped: child.pid }));
        out({ spawned: child.pid });
      } else if (command?.["cmd"] === "daemonize") await daemonize(intermediates);
      else if (command?.["cmd"] === "release") await release(intermediates);
      else if (command?.["cmd"] === "forker" && typeof command["log"] === "string") {
        const loop = 'trap "" TERM; while :; do /bin/sleep 600 & echo $! >> "$1"; /bin/sleep 0.01; done';
        const forker = Bun.spawn(["/bin/sh", "-c", loop, "forker", command["log"]], {
          stdio: ["ignore", "ignore", "ignore"],
          env: { PATH: "/usr/bin:/bin" },
        });
        out({ forker: forker.pid });
      } else if (command?.["cmd"] === "exit") {
        process.exit(Number(command["code"] ?? 0));
      } else out({ got: line });
    }
  }
  if (log !== undefined) appendFileSync(log, '{"eof":true}\n');
  process.exit(0);
}

if (import.meta.main) await main();
