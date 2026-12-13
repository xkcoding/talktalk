import type { RpcId, Scheduler } from "@talktalk/protocol";
import type { Clock } from "@talktalk/protocol";

import type { EffectContext, SessionIdentity, WritePort, SourceRef, LaneControlPort, OpResult } from "../contract.ts";
import type { Redact } from "./content-events.ts";
import type { ContractPhase } from "./contract-evidence.ts";
import type { CodexLaunch, LaunchContext } from "./launch.ts";
import type { RecordingPorts } from "./record.ts";
import type { HostWriteEvidence, RequestEntry, RequestStore } from "./request-state.ts";

export interface ContractPlan {
  readonly phaseTimeoutMs?: Readonly<Partial<Record<ContractPhase, number>>>;
  readonly cwd: string;
  readonly executeCommand: string;
  readonly executeMarker: string;
  readonly resumeCommand: string;
  readonly resumeMarker: string;
  readonly deniedCommand: string;
  readonly interruptCommand: string;
  readonly filePath: string;
  readonly fileContent: string;
  readonly forbiddenPath: string;
}
export interface ContractConnection {
  readonly identity: SessionIdentity;
  monotonicNow(): number;
  readonly scheduler: Scheduler;
  readonly write: WritePort;
  readonly clock: Clock;
  readonly laneControl: LaneControlPort;
  readonly store: RequestStore;
  readonly redact: Redact;
  readonly journalRedactionInstalled: true;
  current(entry: RequestEntry, ctx: EffectContext): Promise<boolean>;
  evidence(entry: RequestEntry, ctx: EffectContext): Promise<HostWriteEvidence>;
  supersedeQueued(ctx: EffectContext): Promise<OpResult<true>>;
  readonly pid: number;
  readonly profileSha256: string;
  readonly validatedProfile: true;
  /** All effect contexts must be real, current host-fenced effects, including protocol denials. */
  effect(requestId?: RpcId): EffectContext;
  /** Complete lines from the current contained process only. Subscribe before its first stdout line. */
  subscribe(
    line: (text: string, source: SourceRef) => void,
    end: () => void,
    settingsChecks?: (params: unknown) => Record<string, boolean>,
  ): () => void;
  stop(): Promise<void>;
}
export interface ContractHost {
  readonly kind: "real";
  readonly approvalId: string;
  readonly context: LaunchContext;
  readonly plan: ContractPlan;
  /** Read-only metadata from the approved executable and actual applied outer profile. */
  inspect(): Promise<{ version: string; binarySha256: string; profileSha256: string; validatedProfile: boolean }>;
  /** The host contains --version and inventory CLI calls under the same profile; raw output stays in memory. */
  inspectInventory(command: CodexLaunch): Promise<{ exitCode: number; stdout: string }>;
  /** Launch under the inspected profile. A fresh process/epoch is mandatory on the second call. */
  open(command: CodexLaunch, epoch: number): Promise<ContractConnection>;
  /** Read only these pre-approved fixture targets. Never agent credentials, history or config. */
  fileDigest(path: string): Promise<string>;
  fileEquals(path: string, expected: string): Promise<boolean>;
  readonly recording?: RecordingPorts;
  /** Release the shared C7 proxy/store even when a pre-launch acceptance check fails. */
  close?(): Promise<void>;
}
