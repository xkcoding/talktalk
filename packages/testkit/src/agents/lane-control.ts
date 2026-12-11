// Scripted lane control port (the lane host's side, implemented for real by lane-host-sandbox).
// The agent path is resolved once, at "lane start"; command processes are a scripted pid list.
import type { KillReport, LaneControlPort } from "./contract.ts";

export interface ScriptedLaneControlOptions {
  /** Resolves the agent executable's real path; called exactly once, when the port is created. */
  readonly resolveAgentPath: () => string;
  /** Pids of command processes the agent has started (the fake's view of the process tree). */
  readonly commandPids?: readonly number[];
}

export class ScriptedLaneControl implements LaneControlPort {
  readonly agentRealPath: string;
  /** Every killCommandTree() result, in call order. */
  readonly kills: KillReport[] = [];
  #commandPids: number[];

  constructor(options: ScriptedLaneControlOptions) {
    this.agentRealPath = options.resolveAgentPath();
    this.#commandPids = [...(options.commandPids ?? [])];
  }

  /** Scripted: the agent started another command process. */
  startCommand(pid: number): void {
    this.#commandPids.push(pid);
  }

  commandProcesses(): Promise<readonly number[]> {
    return Promise.resolve([...this.#commandPids]);
  }

  killCommandTree(): Promise<KillReport> {
    const pids = this.#commandPids.splice(0);
    const report: KillReport = { killed: pids.length, pids };
    this.kills.push(report);
    return Promise.resolve(report);
  }
}
