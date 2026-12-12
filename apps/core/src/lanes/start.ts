// Starting a lane host (design D1, spec "One detached lane host per lane"): a detached process
// (`setsid`: new session and process group) outside any sandbox, same UID as the core. The lane
// host token and injected values travel only through its stdin pipe; the record under the control
// directory keeps the token's hash. A second start while the lane host lives returns it instead.
import fs from "node:fs";
import path from "node:path";

import type { LaneId } from "@talktalk/protocol";

import type { Random } from "../kernel/ports.ts";
import type { LaneEnvelope } from "./host/envelope.ts";
import { hashToken, hostAlive, laneDir, processStart, readLaneRecord, writeLaneRecord } from "./records.ts";

export interface StartLaneRequest {
  /** Runs the lane-host entry (`talktalk-core lane-host` in production); the envelope arrives on stdin. */
  readonly hostArgv: readonly string[];
  /** The lane host's complete environment (nothing inherited from the core). */
  readonly hostEnv: Readonly<Record<string, string>>;
  readonly envelope: Omit<LaneEnvelope, "token">;
  /** Agent executable real path pinned for this lane start (recorded for the lane control port). */
  readonly agentRealPath: string | null;
  readonly random: Pick<Random, "bytes">;
}

export type StartLaneResult = {
  readonly laneId: LaneId;
  readonly hostPid: number;
  /** False when a live lane host already served the lane; nothing was started. */
  readonly started: boolean;
};

export async function startLane(request: StartLaneRequest): Promise<StartLaneResult> {
  const { laneId, controlDir } = request.envelope;
  const existing = readLaneRecord(controlDir, laneId);
  if (existing?.hostPid !== null && existing !== undefined && hostAlive(existing))
    return { laneId, hostPid: existing.hostPid, started: false };
  const token = Buffer.from(request.random.bytes(32)).toString("hex");
  const base = { laneId, tokenHash: hashToken(token), agentRealPath: request.agentRealPath };
  writeLaneRecord(controlDir, { ...base, hostPid: null, hostStart: null });
  const dir = laneDir(controlDir, laneId);
  const stderr = fs.openSync(path.join(dir, "host.stderr.log"), "a", 0o600);
  let proc: Bun.Subprocess<"pipe", "ignore", number>;
  try {
    proc = Bun.spawn([...request.hostArgv], {
      cwd: dir,
      env: { ...request.hostEnv },
      detached: true,
      stdin: "pipe",
      stdout: "ignore",
      stderr,
    });
  } finally {
    fs.closeSync(stderr);
  }
  void proc.stdin.write(JSON.stringify({ ...request.envelope, token }));
  await proc.stdin.end();
  proc.unref();
  writeLaneRecord(controlDir, { ...base, hostPid: proc.pid, hostStart: processStart(proc.pid) ?? null });
  return { laneId, hostPid: proc.pid, started: true };
}
