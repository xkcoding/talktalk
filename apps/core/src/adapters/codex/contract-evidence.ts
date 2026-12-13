import { isPlainObject } from "@talktalk/protocol";

import { decodeEnvelope, type Envelope } from "./envelope.ts";
import type { RequestEntry } from "./request-state.ts";

export type ContractPhase = "execute" | "file" | "interrupt" | "resume";
export interface ContractIdentity {
  readonly threadId: string;
  readonly epoch: number;
  readonly profileSha256: string;
}
export interface ContractObservation {
  readonly phase: ContractPhase;
  readonly direction: "client-to-agent" | "agent-to-client";
  readonly line: string;
  readonly at: number;
}
interface Approval {
  readonly id: string | number;
  readonly method: string;
  readonly itemId: string;
  readonly threadId: string;
  readonly openedAt: number;
  writtenAt?: number;
  resolvedAt?: number;
  decision?: "accept" | "decline";
}
export interface ExecutionProof {
  readonly itemId: string;
  readonly command: string;
  readonly exitCode: number;
  readonly status: string;
  readonly marker: boolean;
  readonly denied: boolean;
}
export interface PhaseEvidence {
  readonly phase: ContractPhase;
  readonly identity: ContractIdentity;
  readonly approvals: readonly {
    readonly method: string;
    readonly resolution: "answered" | "cleared";
    readonly lifetimeMs: number;
  }[];
  readonly executions: readonly ExecutionProof[];
  readonly terminal: string | undefined;
  readonly isolationViolations: number;
  readonly fileCompleted: boolean;
}

/** Retain only approved command strings and fixed outcomes; never retain arbitrary model text or output. */
export class ContractEvidence {
  readonly #identity: ContractIdentity;
  readonly #phase: ContractPhase;
  readonly #commands: ReadonlyMap<string, string>;
  readonly #approvals = new Map<string | number, Approval>();
  readonly #executions: ExecutionProof[] = [];
  #terminal: string | undefined;
  #violations = 0;
  #fileCompleted = false;
  #lastAt = -1;
  readonly #production: (() => readonly RequestEntry[]) | undefined;
  constructor(
    identity: ContractIdentity,
    phase: ContractPhase,
    commands: ReadonlyMap<string, string>,
    production?: () => readonly RequestEntry[],
  ) {
    this.#production = production;
    this.#identity = identity;
    this.#phase = phase;
    this.#commands = commands;
  }
  observe(observation: ContractObservation): void {
    if (observation.phase !== this.#phase || !Number.isFinite(observation.at) || observation.at < this.#lastAt)
      throw new Error("contract_observation_order_invalid");
    this.#lastAt = observation.at;
    const frame = decodeEnvelope(observation.line);
    if (frame === undefined) throw new Error("contract_frame_invalid");
    if (observation.direction === "client-to-agent") {
      if (frame.kind === "response") {
        const pending = this.#approvals.get(frame.id);
        const decision = isPlainObject(frame.result) ? frame.result["decision"] : undefined;
        if (pending !== undefined && (decision === "accept" || decision === "decline")) {
          if (this.#production === undefined && (pending.resolvedAt !== undefined || pending.writtenAt !== undefined))
            throw new Error("contract_late_or_duplicate_answer");
          pending.writtenAt = observation.at;
          pending.decision = decision;
        }
      }
      return;
    }
    if (frame.kind === "request") {
      if (frame.method === "mcpServer/elicitation/request") this.#violations += 1;
      if (
        frame.method === "item/commandExecution/requestApproval" ||
        frame.method === "item/fileChange/requestApproval"
      ) {
        const params = frame.params;
        if (
          !isPlainObject(params) ||
          params["threadId"] !== this.#identity.threadId ||
          typeof params["itemId"] !== "string" ||
          this.#approvals.has(frame.id)
        )
          throw new Error("contract_approval_identity_invalid");
        this.#approvals.set(frame.id, {
          id: frame.id,
          method: frame.method,
          itemId: params["itemId"],
          threadId: params["threadId"],
          openedAt: observation.at,
        });
      }
    }
    if (frame.kind === "notification") this.#notification(frame, observation.at);
  }
  #notification(frame: Extract<Envelope, { kind: "notification" }>, at: number): void {
    if (
      frame.method === "hook/started" ||
      frame.method === "hook/completed" ||
      frame.method === "item/mcpToolCall/progress"
    )
      this.#violations += 1;
    const params = frame.params;
    if (!isPlainObject(params)) return;
    if (frame.method === "serverRequest/resolved") {
      const id = params["requestId"];
      if (typeof id !== "string" && typeof id !== "number") throw new Error("contract_resolution_invalid");
      const pending = this.#approvals.get(id);
      if (pending === undefined || pending.threadId !== params["threadId"] || pending.resolvedAt !== undefined)
        throw new Error("contract_resolution_identity_invalid");
      pending.resolvedAt = at;
    }
    if (params["threadId"] !== this.#identity.threadId) return;
    const item = params["item"];
    if (isPlainObject(item) && item["type"] === "mcpToolCall") this.#violations += 1;
    if (frame.method === "turn/completed") {
      const turn = params["turn"];
      if (isPlainObject(turn) && typeof turn["status"] === "string") this.#terminal = turn["status"];
    }
    if (frame.method !== "item/completed" || !isPlainObject(item)) return;
    if (item["type"] === "fileChange" && item["status"] === "completed") {
      this.#fileCompleted = [...this.#approvals.values()].some(
        (approval) =>
          approval.itemId === item["id"] &&
          approval.method === "item/fileChange/requestApproval" &&
          approval.decision === "accept" &&
          approval.resolvedAt !== undefined,
      );
    }
    const command = item["command"],
      exitCode = item["exitCode"],
      itemId = item["id"],
      status = item["status"],
      output = item["aggregatedOutput"];
    if (
      item["type"] === "commandExecution" &&
      typeof command === "string" &&
      this.#commands.has(command) &&
      typeof exitCode === "number" &&
      Number.isInteger(exitCode) &&
      typeof itemId === "string" &&
      typeof status === "string"
    ) {
      const marker = this.#commands.get(command);
      this.#executions.push({
        itemId,
        command,
        exitCode,
        status,
        marker: typeof output === "string" && marker !== undefined && output.includes(marker),
        denied: typeof output === "string" && /operation not permitted|permission denied/i.test(output),
      });
    }
  }
  report(): PhaseEvidence {
    const production = this.#production?.();
    const approvals = [...this.#approvals.values()].map((approval) => {
      const entry = production?.find((candidate) => candidate.request.rpcId === approval.id);
      if (production !== undefined && entry?.state !== "answered" && entry?.state !== "cleared")
        throw new Error("contract_production_resolution_missing");
      if (approval.resolvedAt === undefined) throw new Error("contract_approval_unresolved");
      return {
        method: approval.method,
        resolution:
          entry !== undefined
            ? entry.state === "answered"
              ? ("answered" as const)
              : ("cleared" as const)
            : approval.writtenAt !== undefined && approval.writtenAt <= approval.resolvedAt
              ? ("answered" as const)
              : ("cleared" as const),
        lifetimeMs: approval.resolvedAt - approval.openedAt,
      };
    });
    return {
      phase: this.#phase,
      identity: this.#identity,
      approvals,
      executions: [...this.#executions],
      terminal: this.#terminal,
      isolationViolations: this.#violations,
      fileCompleted:
        production === undefined
          ? this.#fileCompleted
          : production.some(
              (entry) =>
                entry.method === "item/fileChange/requestApproval" &&
                entry.state === "answered" &&
                entry.authorizedDecision === "accept" &&
                entry.itemStatus === "completed",
            ),
    };
  }
}
