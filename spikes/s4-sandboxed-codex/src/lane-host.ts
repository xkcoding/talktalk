// Lane host for the RA6 test (outside the sandbox, same UID). Spawns the sandboxed agent, journals
// every agent line with an offset BEFORE forwarding it, and keeps (re)connecting to the core socket.
// S4_MODE=codex: sandbox-exec -f L1.sb codex app-server (isolation -c args), thread/start on start,
//               {"turn": "..."} from the core -> turn/start; turn/completed -> core.
// S4_MODE=dummy: a sandboxed `sleep 900` child, used for the negative controls.
import { appendFileSync } from "node:fs";
import type { Socket } from "bun";
import { L1, ROOT } from "./env.ts";
import { spawnLaneCodex } from "./lane.ts";

const dir = process.env.S4_DIR!;
const mode = process.env.S4_MODE ?? "dummy";
const log = (o: object) => appendFileSync(`${dir}/lanehost.ndjson`, JSON.stringify({ t: new Date().toISOString(), pid: process.pid, ...o }) + "\n");
const ps = (pid: number) => Bun.spawnSync(["/bin/ps", "-o", "pid=,ppid=,pgid=,sess=", "-p", String(pid)], { stdout: "pipe" }).stdout.toString().trim();
let offset = 0;
const journal = (line: string) => appendFileSync(`${dir}/journal.ndjson`, JSON.stringify({ offset: offset++, connEpoch: 1, line: line.slice(0, 2000) }) + "\n");

let core: Socket | null = null;
const toCore = (o: object) => {
  if (core) core.write(JSON.stringify(o) + "\n");
  else log({ event: "core.down.buffered", o }); // spike: the real host keeps the journal offset instead
};

log({ event: "lanehost.start", ps: ps(process.pid), mode });
let agentPid = 0;
let threadId = "";
let codex: ReturnType<typeof spawnLaneCodex> | null = null;
let text = "";

if (mode === "codex") {
  codex = spawnLaneCodex({ profile: `${ROOT}/profiles/L1.sb`, log: "lanehost-codex-wire.ndjson" });
  agentPid = codex.proc.pid;
  codex.on((m) => {
    journal(JSON.stringify(m));
    if (m.method === "item/agentMessage/delta") text += m.params?.delta ?? "";
    if (m.method === "turn/completed") {
      toCore({ event: "turnCompleted", turnId: m.params.turn.id, status: m.params.turn.status, text: text.trim().slice(0, 200) });
      text = "";
    }
  });
  await codex.init("talktalk-s4-lanehost");
  const th = await codex.request("thread/start", { cwd: L1.worktree, approvalPolicy: "never", sandbox: "workspace-write", ephemeral: false });
  threadId = th.thread.id;
  codex.exited.then((code) => (log({ event: "agent.exited", code }), toCore({ event: "agentExited", code })));
} else {
  const p = Bun.spawn(["/usr/bin/sandbox-exec", "-f", `${ROOT}/profiles/L1.sb`, "/bin/sleep", "900"], { cwd: L1.worktree, stdout: "ignore", stderr: "ignore" });
  agentPid = p.pid;
}
log({ event: "agent.started", agentPid, agentPs: ps(agentPid), threadId });

async function connectLoop() {
  for (;;) {
    if (!core) {
      try {
        await Bun.connect({
          unix: `${dir}/core.sock`,
          socket: {
            open(s) {
              core = s;
              log({ event: "core.connected" });
              s.write(JSON.stringify({ event: "hello", laneHostPid: process.pid, agentPid, threadId, journalOffset: offset }) + "\n");
            },
            data(_s, d) {
              for (const line of d.toString().split("\n").filter(Boolean)) {
                const cmd = JSON.parse(line);
                log({ event: "from.core", cmd });
                if (cmd.turn && codex)
                  codex
                    .request("turn/start", { threadId, input: [{ type: "text", text: cmd.turn, text_elements: [] }], sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" } })
                    .then((r) => toCore({ event: "turnStarted", turnId: r.turn.id }))
                    .catch((e) => toCore({ event: "turnError", error: String(e) }));
              }
            },
            close() {
              core = null;
              log({ event: "core.disconnected" });
            },
            error() {
              core = null;
            },
          },
        });
      } catch {
        /* core not up yet */
      }
    }
    await Bun.sleep(500);
  }
}
void connectLoop();
process.on("SIGTERM", () => {
  log({ event: "lanehost.sigterm" });
  process.exit(0);
});
