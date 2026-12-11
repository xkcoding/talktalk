// A core process for the restart tests (task 2.4): the test core (listener + endpoint + store) in
// its own process, so a test can SIGKILL it and start another on the same database and socket.
// It prints one JSON line per endpoint event on stdout.
import fs from "node:fs";
import path from "node:path";

import type { LaneId } from "@talktalk/protocol";

import { systemPorts } from "../../kernel/ports.ts";
import { startTestCore } from "./core.ts";

/** Path of this entrypoint, for the test's spawn. */
export const CORE_CHILD_ENTRY = import.meta.path;

export type ChildEvent =
  | { readonly kind: "listening" }
  | { readonly kind: "connected"; readonly laneId: LaneId; readonly hostPid: number; readonly agentPid: number | null }
  | { readonly kind: "applied"; readonly laneId: LaneId; readonly offset: number; readonly outcome: string };

export interface CoreChild {
  readonly pid: number;
  /** Resolves with the first event (already seen or future) that matches. */
  next(match: (event: ChildEvent) => boolean): Promise<ChildEvent>;
  readonly events: ChildEvent[];
  readonly exited: Promise<number | null>;
}

export function spawnCoreChild(root: string): CoreChild {
  const proc = Bun.spawn([process.execPath, CORE_CHILD_ENTRY, root], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    env: { PATH: "/usr/bin:/bin", TMPDIR: path.join(root, "tmp") },
  });
  const events: ChildEvent[] = [];
  const waiters: { match: (event: ChildEvent) => boolean; resolve: (event: ChildEvent) => void }[] = [];
  void (async () => {
    let buffer = "";
    for await (const chunk of proc.stdout) {
      buffer += new TextDecoder().decode(chunk);
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const event: ChildEvent = JSON.parse(line);
        events.push(event);
        for (const waiter of waiters.filter((entry) => entry.match(event))) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(event);
        }
      }
    }
  })();
  return {
    pid: proc.pid,
    events,
    exited: proc.exited,
    next: (match) => {
      const seen = events.find(match);
      return seen === undefined ? new Promise((resolve) => waiters.push({ match, resolve })) : Promise.resolve(seen);
    },
  };
}

const print = (event: ChildEvent) => process.stdout.write(`${JSON.stringify(event)}\n`);

async function main(): Promise<void> {
  const root = process.argv[2];
  if (root === undefined) process.exit(64);
  const socket = path.join(root, "ctl", "run", "lanes.sock");
  fs.rmSync(socket, { force: true }); // a SIGKILLed core leaves its socket file behind
  const core = await startTestCore({ root, ports: systemPorts() });
  core.endpoint.onEvent((event) => {
    if (event.kind === "connected")
      print({ kind: "connected", laneId: event.laneId, hostPid: event.hello.hostPid, agentPid: event.hello.agentPid });
    if (event.kind === "applied")
      print({ kind: "applied", laneId: event.laneId, offset: event.record.offset, outcome: event.outcome });
  });
  process.on("SIGTERM", () => {
    core.stop();
    process.exit(0);
  });
  print({ kind: "listening" });
}

if (import.meta.main) await main();
