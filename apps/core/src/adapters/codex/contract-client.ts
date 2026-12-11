import { FRAME_LIMITS, isPlainObject, type Cancel, type RpcId } from "@talktalk/protocol";

import { ContractEvidence, type ContractPhase, type PhaseEvidence } from "./contract-evidence.ts";
import type { ContractConnection, ContractPlan } from "./contract-host.ts";
import { decodeEnvelope, type Envelope } from "./envelope.ts";
import { IsolationGate } from "./isolation-gate.ts";
import { CodexPolicy } from "./policy.ts";
import type { RecordingInput, RecordingPorts } from "./record.ts";
import { decisionList } from "./request-context.ts";
import { CodexTransport } from "./transport.ts";

interface PhaseWaiter {
  readonly done: ReturnType<typeof Promise.withResolvers<void>>;
  readonly requested: ReturnType<typeof Promise.withResolvers<void>>;
  readonly cancel: Cancel;
  terminal: boolean;
  turnId?: string;
}
/** Real harness endpoint; host controls contained processes, journaling, effects and their write fence. */
export class ContractClient {
  readonly #connection: ContractConnection;
  readonly #plan: ContractPlan;
  readonly #profile: string;
  readonly #policy: CodexPolicy;
  readonly #transport: CodexTransport;
  readonly #isolation: IsolationGate;
  readonly #pending = new Set<RpcId>();
  readonly #fileItems = new Set<string>();
  readonly #unsubscribe: () => void;
  #collector: ContractEvidence | undefined;
  #phase: ContractPhase | undefined;
  #waiter: PhaseWaiter | undefined;
  #threadId: string | undefined;
  #failed = false;
  #closing = false;
  readonly #scanner: RecordingPorts["scanner"];
  #captureBytes = 0;
  readonly #seenCommands = new Map<string, string>();
  #capture: RecordingInput["records"][number][] = [];
  readonly captures: RecordingInput[] = [];
  readonly #fingerprint: string;
  constructor(
    connection: ContractConnection,
    plan: ContractPlan,
    profile: string,
    policy: CodexPolicy,
    fingerprint: string,
    scanner?: RecordingPorts["scanner"],
  ) {
    this.#scanner = scanner;
    this.#fingerprint = fingerprint;
    this.#connection = connection;
    this.#plan = plan;
    this.#profile = profile;
    this.#policy = policy;
    this.#transport = new CodexTransport({
      identity: connection.identity,
      scheduler: connection.scheduler,
      write: {
        write: async (line, ctx) => {
          const receipt = await connection.write.write(line, ctx);
          if (receipt.written) this.#collect("client-to-agent", line);
          return receipt;
        },
      },
      onRequest: (frame) => {
        void this.#request(frame).catch(() => this.#fail());
      },
      onNotification: (frame) => this.#notification(frame),
      onError: () => this.#fail(),
    });
    this.#isolation = new IsolationGate(
      {
        scheduler: connection.scheduler,
        rpc: { request: (method, params) => this.#transport.request(method, params, connection.effect()) },
        decline: (id, result) => this.#transport.respond(id, result, connection.effect(id)),
        stop: () => this.#fail(),
      },
      plan.cwd,
    );
    this.#unsubscribe = connection.subscribe(
      (line) => {
        try {
          if (new TextEncoder().encode(line).length > FRAME_LIMITS.lane) {
            this.#fail();
            return;
          }
          const frame = decodeEnvelope(line);
          if (frame === undefined) {
            this.#fail();
            return;
          }
          this.#collect("agent-to-client", line);
          this.#transport.receive(new TextEncoder().encode(`${line}\n`));
          void this.#isolation.observe(frame).catch(() => this.#fail());
        } catch {
          this.#fail();
        }
      },
      () => this.#fail(),
    );
  }
  get threadId(): string {
    if (this.#threadId === undefined) throw new Error("contract_thread_missing");
    return this.#threadId;
  }
  async start(resumeId?: string): Promise<string> {
    const initialized = await this.#transport.initialize(
      { clientInfo: { name: "talktalk-contract", version: "0.0.0" }, capabilities: { experimentalApi: true } },
      this.#connection.effect(),
    );
    if (!initialized.ok || !(await this.#isolation.beforeThread()).ok)
      throw new Error("contract_initialize_or_isolation_failed");
    const result = await this.#transport.request(
      resumeId === undefined ? "thread/start" : "thread/resume",
      resumeId === undefined ? this.#policy.thread() : this.#policy.resume(resumeId),
      this.#connection.effect(),
    );
    if (!result.ok || !isPlainObject(result.value) || !this.#policy.matchesResponse(result.value))
      throw new Error("contract_thread_policy_failed");
    const thread = result.value["thread"];
    if (
      !isPlainObject(thread) ||
      typeof thread["id"] !== "string" ||
      thread["cwd"] !== this.#plan.cwd ||
      (resumeId !== undefined && thread["id"] !== resumeId)
    )
      throw new Error("contract_thread_identity_failed");
    this.#threadId = thread["id"];
    if (!(await this.#isolation.afterThread(this.#threadId)).ok || this.#failed)
      throw new Error("contract_thread_isolation_failed");
    return this.#threadId;
  }
  #collect(direction: "client-to-agent" | "agent-to-client", line: string): void {
    this.#record(direction, line);
    if (this.#collector !== undefined && this.#phase !== undefined)
      this.#collector.observe({ phase: this.#phase, direction, line, at: this.#connection.monotonicNow() });
  }
  #record(direction: "client-to-agent" | "agent-to-client", line: string): void {
    if (this.#scanner === undefined || this.#phase === undefined) return;
    const frame = decodeEnvelope(line);
    // During a phase, retain only operational frames; never account/config data or resumed history.
    if (frame === undefined || frame.kind === "error") return;
    if (
      frame.kind === "notification" &&
      !["turn/started", "turn/completed", "item/started", "item/completed", "serverRequest/resolved"].includes(
        frame.method,
      )
    )
      return;
    if (frame.kind === "notification" && frame.method.startsWith("item/")) {
      const item = isPlainObject(frame.params) ? frame.params["item"] : undefined;
      if (!isPlainObject(item) || !["commandExecution", "fileChange"].includes(String(item["type"]))) return;
    }
    if (this.#capture.length >= 100_000 || this.#scanner.scan(line).length > 0)
      throw new Error("contract_capture_refused");
    this.#captureBytes += new TextEncoder().encode(line).length;
    if (this.#captureBytes > 16 * 1024 * 1024) throw new Error("contract_capture_too_large");
    this.#capture.push({ direction, frame: JSON.parse(line) });
  }
  async #request(frame: Extract<Envelope, { kind: "request" }>): Promise<void> {
    if (frame.method === "mcpServer/elicitation/request") return; // IsolationGate sends the exact pinned decline.
    const params = frame.params;
    if (!isPlainObject(params) || params["threadId"] !== this.#threadId || this.#waiter === undefined) {
      await this.#transport.rejectUnknown(frame.id, this.#connection.effect(frame.id));
      this.#fail();
      return;
    }
    this.#pending.add(frame.id);
    if (
      this.#phase === "interrupt" &&
      frame.method === "item/commandExecution/requestApproval" &&
      params["command"] === this.#plan.interruptCommand
    ) {
      this.#waiter.requested.resolve();
      return;
    }
    const command = params["command"];
    const approved =
      this.#phase === "execute"
        ? [this.#plan.executeCommand]
        : this.#phase === "resume"
          ? [this.#plan.resumeCommand, this.#plan.deniedCommand]
          : [];
    const commandAllowed =
      frame.method === "item/commandExecution/requestApproval" &&
      typeof command === "string" &&
      approved.includes(command) &&
      params["cwd"] === this.#plan.cwd &&
      params["networkApprovalContext"] == null &&
      params["additionalPermissions"] == null;
    const fileAllowed =
      this.#phase === "file" &&
      frame.method === "item/fileChange/requestApproval" &&
      typeof params["itemId"] === "string" &&
      this.#fileItems.has(params["itemId"]);
    if (!commandAllowed && !fileAllowed) {
      if (
        frame.method === "item/commandExecution/requestApproval" ||
        frame.method === "item/fileChange/requestApproval"
      )
        await this.#transport.respond(frame.id, { decision: "decline" }, this.#connection.effect(frame.id));
      else await this.#transport.rejectUnknown(frame.id, this.#connection.effect(frame.id));
      this.#fail();
      return;
    }
    const decisions = decisionList(params["availableDecisions"]);
    if (
      !decisions.decisionsValid ||
      (decisions.availableDecisions !== undefined && !decisions.availableDecisions.includes("accept"))
    ) {
      this.#fail();
      return;
    }
    if (!(await this.#transport.respond(frame.id, { decision: "accept" }, this.#connection.effect(frame.id))).ok)
      this.#fail();
  }
  #notification(frame: Extract<Envelope, { kind: "notification" }>): void {
    const params = frame.params;
    if (!isPlainObject(params)) return;
    if (frame.method === "serverRequest/resolved") {
      const id = params["requestId"];
      if (params["threadId"] !== this.#threadId || (typeof id !== "string" && typeof id !== "number")) {
        this.#fail();
        return;
      }
      this.#pending.delete(id);
      this.#transport.resolveServer(id);
    }
    if (params["threadId"] === this.#threadId) {
      const item = params["item"];
      if (frame.method === "item/started" && isPlainObject(item) && item["type"] === "commandExecution") {
        const allowed =
          this.#phase === "execute"
            ? [this.#plan.executeCommand]
            : this.#phase === "resume"
              ? [this.#plan.resumeCommand, this.#plan.deniedCommand]
              : this.#phase === "interrupt"
                ? [this.#plan.interruptCommand]
                : [];
        const command = item["command"],
          id = item["id"];
        if (
          typeof command !== "string" ||
          typeof id !== "string" ||
          !allowed.includes(command) ||
          (this.#seenCommands.has(command) && this.#seenCommands.get(command) !== id)
        ) {
          this.#fail();
          return;
        }
        this.#seenCommands.set(command, id);
      }
      if (
        frame.method === "item/started" &&
        isPlainObject(item) &&
        item["type"] === "fileChange" &&
        typeof item["id"] === "string" &&
        Array.isArray(item["changes"]) &&
        item["changes"].length === 1
      ) {
        const change: unknown = item["changes"][0];
        const kind = isPlainObject(change) ? change["kind"] : undefined;
        if (
          isPlainObject(change) &&
          change["path"] === this.#plan.filePath &&
          isPlainObject(kind) &&
          (kind["type"] === "add" || kind["type"] === "update") &&
          (kind["move_path"] == null || kind["move_path"] === this.#plan.filePath)
        )
          this.#fileItems.add(item["id"]);
      }
      const turn = params["turn"];
      if (
        this.#waiter !== undefined &&
        frame.method === "turn/completed" &&
        isPlainObject(turn) &&
        typeof turn["id"] === "string"
      ) {
        if (this.#waiter.turnId !== undefined && this.#waiter.turnId !== turn["id"]) {
          this.#fail();
          return;
        }
        this.#waiter.turnId = turn["id"];
        this.#waiter.terminal = true;
      }
    }
    if (this.#waiter?.terminal && this.#pending.size === 0) this.#waiter.done.resolve();
  }
  async turn(phase: ContractPhase, prompt: string): Promise<PhaseEvidence> {
    if (this.#failed || !this.#isolation.ready || this.#waiter !== undefined) throw new Error("contract_not_ready");
    this.#phase = phase;
    this.#capture = [];
    this.#captureBytes = 0;
    this.#seenCommands.clear();
    const commands = new Map([
      [this.#plan.executeCommand, this.#plan.executeMarker],
      [this.#plan.resumeCommand, this.#plan.resumeMarker],
      [this.#plan.deniedCommand, ""],
      [this.#plan.interruptCommand, ""],
    ]);
    this.#collector = new ContractEvidence(
      { threadId: this.threadId, epoch: this.#connection.identity.connEpoch, profileSha256: this.#profile },
      phase,
      commands,
    );
    const done = Promise.withResolvers<void>(),
      requested = Promise.withResolvers<void>();
    // Both promises are observed immediately; either may reject during the turn/start request.
    void done.promise.catch(() => {});
    void requested.promise.catch(() => {});
    const cancel = this.#connection.scheduler.after(120_000, () => this.#fail());
    this.#waiter = { done, requested, cancel, terminal: false };
    try {
      const result = await this.#transport.request(
        "turn/start",
        this.#policy.turn(this.threadId, prompt),
        this.#connection.effect(),
      );
      const turn = result.ok && isPlainObject(result.value) ? result.value["turn"] : undefined;
      if (
        !isPlainObject(turn) ||
        typeof turn["id"] !== "string" ||
        (this.#waiter.turnId !== undefined && this.#waiter.turnId !== turn["id"])
      )
        throw new Error("contract_turn_identity_failed");
      this.#waiter.turnId = turn["id"];
      if (phase === "interrupt") {
        await requested.promise;
        if (
          !(
            await this.#transport.request(
              "turn/interrupt",
              { threadId: this.threadId, turnId: turn["id"] },
              this.#connection.effect(),
            )
          ).ok
        )
          throw new Error("contract_interrupt_failed");
      }
      await done.promise;
      if (
        phase === "interrupt" &&
        !(
          await this.#transport.request(
            "thread/backgroundTerminals/clean",
            { threadId: this.threadId },
            this.#connection.effect(),
          )
        ).ok
      )
        throw new Error("contract_cleanup_failed");
      if (this.#failed) throw new Error("contract_connection_failed");
      const report = this.#collector.report();
      if (this.#scanner !== undefined)
        this.captures.push({
          scenario: `contract-${phase}`,
          version: "0.173.0",
          fingerprint: this.#fingerprint,
          epoch: this.#connection.identity.connEpoch,
          records: this.#capture,
          expected: [report],
        });
      return report;
    } finally {
      cancel();
      this.#waiter = undefined;
      this.#collector = undefined;
      this.#phase = undefined;
    }
  }
  #fail(): void {
    if (this.#failed) return;
    this.#failed = true;
    this.#waiter?.done.reject(new Error("contract_connection_failed"));
    this.#waiter?.requested.reject(new Error("contract_connection_failed"));
    this.#transport.close("contract_connection_failed");
    void this.#connection.stop().catch(() => {});
  }
  async close(): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    this.#failed = true;
    this.#unsubscribe();
    this.#transport.close();
    await this.#connection.stop();
  }
}
