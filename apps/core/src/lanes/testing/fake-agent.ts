// A small stdio agent for lane-host tests: reads JSON commands on stdin, writes JSON lines on
// stdout. It opens no files or sockets; `spawn` starts `/bin/sleep` grandchildren (optionally in a
// new session, i.e. another process group) for the command tree tests.
//   {"cmd":"emit","lines":[...]}  print each line      {"cmd":"env"}  print its environment
//   {"cmd":"spawn","newGroup":b}  start a grandchild   {"cmd":"exit","code":n}  exit with n
//   anything else                 print {"got": <line>}
// argv: `--emit <n>` prints n numbered lines at start; `--later <ms> <n>` prints n lines after ms.

/** Path of this entrypoint, for the parent's spawn. */
export const FAKE_AGENT_ENTRY = import.meta.path;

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
  let buffer = "";
  for await (const chunk of Bun.stdin.stream()) {
    buffer += new TextDecoder().decode(chunk);
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const command = parse(line);
      if (command?.["cmd"] === "emit" && Array.isArray(command["lines"])) {
        for (const text of command["lines"]) process.stdout.write(`${String(text)}\n`);
      } else if (command?.["cmd"] === "env") out({ env: process.env, argv: process.argv.slice(2), cwd: process.cwd() });
      else if (command?.["cmd"] === "spawn") {
        const child = Bun.spawn(["/bin/sleep", "600"], {
          detached: command["newGroup"] === true,
          stdio: ["ignore", "ignore", "ignore"],
          env: {},
        });
        children.push(child);
        void child.exited.then(() => out({ reaped: child.pid }));
        out({ spawned: child.pid });
      } else if (command?.["cmd"] === "exit") {
        process.exit(Number(command["code"] ?? 0));
      } else out({ got: line });
    }
  }
  process.exit(0);
}

if (import.meta.main) await main();
