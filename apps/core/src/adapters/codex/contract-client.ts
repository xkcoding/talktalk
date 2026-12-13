import { FRAME_LIMITS, isPlainObject, type Cancel } from "@talktalk/protocol";

import type { AgentEvent, RequestAnswer } from "../contract.ts";
import { contractAllows } from "./contract-decisions.ts";
import { ContractEvidence, type ContractPhase, type PhaseEvidence } from "./contract-evidence.ts";
import type { ContractConnection, ContractPlan } from "./contract-host.ts";
import { ContractProviderProbe } from "./contract-provider.ts";
import type { DriverReadiness } from "./driver-readiness.ts";
import { codexCapabilities } from "./driver.ts";
import { decodeEnvelope } from "./envelope.ts";
import { checkSkills } from "./isolation.ts";
import type { CodexPolicy } from "./policy.ts";
import type { RecordingInput, RecordingPorts } from "./record.ts";
import type { RequestEntry } from "./request-state.ts";
import { createCodexRuntime, type CodexRuntime } from "./session-runtime.ts";

interface PhaseWaiter {
  readonly done: ReturnType<typeof Promise.withResolvers<void>>;
  readonly requested: ReturnType<typeof Promise.withResolvers<void>>;
  readonly cancel: Cancel;
  terminal: boolean;
}
/** Probe authorization and observation only. All protocol/lifecycle effects use production components. */
export class ContractClient {
  readonly #connection: ContractConnection;
  readonly #plan: ContractPlan;
  readonly #provider = new ContractProviderProbe();
  readonly #profile: string;
  readonly #policy: CodexPolicy;
  #runtime: CodexRuntime | undefined;
  #unsubscribe: (() => void) | undefined;
  #collector: ContractEvidence | undefined;
  #phase: ContractPhase | undefined;
  #waiter: PhaseWaiter | undefined;
  #failed = false;
  #closing = false;
  #stopping: Promise<void> | undefined;
  readonly #answering = new Set<Promise<void>>();
  readonly #scanner: RecordingPorts["scanner"];
  #captureBytes = 0;
  readonly #seenCommands = new Map<string, string>();
  #capture: RecordingInput["records"][number][] = [];
  readonly captures: RecordingInput[] = [];
  readonly #fingerprint: string;
  readonly #readiness: DriverReadiness;
  constructor(
    connection: ContractConnection,
    plan: ContractPlan,
    profile: string,
    policy: CodexPolicy,
    fingerprint: string,
    readiness: DriverReadiness,
    scanner?: RecordingPorts["scanner"],
  ) {
    this.#connection = connection;
    this.#plan = plan;
    this.#profile = profile;
    this.#policy = policy;
    this.#fingerprint = fingerprint;
    this.#readiness = readiness;
    this.#scanner = scanner;
  }
  get threadId(): string {
    const id = this.#runtime?.lifecycle.threadId;
    if (!id) throw new Error("contract_thread_missing");
    return id;
  }
  async start(resumeId?: string): Promise<string> {
    const connection = this.#connection,
      identity = connection.identity;
    if (!connection.journalRedactionInstalled || connection.redact.stream === undefined)
      throw new Error("contract_redaction_missing");
    const created = await createCodexRuntime({
      request: {
        identity,
        instance: {
          instanceId: identity.instanceId,
          driver: "codex",
          executablePath: connection.laneControl.agentRealPath,
        },
        ports: {
          clock: connection.clock,
          laneControl: connection.laneControl,
          write: {
            write: async (line, ctx) => {
              const receipt = await connection.write.write(line, ctx);
              if (receipt.written) this.#collect("client-to-agent", line);
              return receipt;
            },
          },
        },
        onEvent: (event) => this.#event(event),
      },
      policy: this.#policy,
      capabilities: this.#policy.capabilities(codexCapabilities()),
      readiness: this.#readiness,
      scheduler: connection.scheduler,
      store: connection.store,
      redact: connection.redact,
      effect: (id) => connection.effect(id),
      evidence: (entry, ctx) => connection.evidence(entry, ctx),
      supersedeQueued: (ctx) => connection.supersedeQueued(ctx),
      decisions: {
        current: (entry, ctx) => connection.current(entry, ctx),
        authorize: (entry) =>
          Promise.resolve({
            ok: true,
            value: {
              kind: "decision",
              by: "owner",
              decision: contractAllows(entry, this.#phase, this.#plan) ? "accept" : "decline",
            },
          }),
      },
      matchesAuthorizedAnswer: (answer) => Promise.resolve(this.#matches(answer)),
      stop: () => this.#stop(),
    });
    if (!created.ok) throw new Error("contract_store_unavailable");
    const runtime = created.value;
    this.#runtime = runtime;
    this.#unsubscribe = connection.subscribe(
      (line, source) => {
        try {
          if (new TextEncoder().encode(line).length > FRAME_LIMITS.lane) throw new Error("contract_frame_invalid");
          const frame = decodeEnvelope(line);
          if (!frame) throw new Error("contract_frame_invalid");
          if (this.#provider.consume(frame)) return;
          this.#collect("agent-to-client", line);
          this.#checkCommand(line);
          void runtime.session.receive(line, source).catch(() => this.#fail());
        } catch {
          this.#fail();
        }
      },
      () => {
        runtime.session.eof();
        this.#fail();
      },
      runtime.settingsChecks,
    );
    const initialized = await runtime.initialize("0.177.3");
    if (initialized.ok && !(await this.#provider.verify(connection, this.#plan.cwd))) {
      this.#fail();
      throw new Error("contract_provider_refused");
    }
    const started = initialized.ok
      ? resumeId === undefined
        ? await runtime.lifecycle.start(connection.effect())
        : await runtime.session.resume(
            { threadId: resumeId, by: "owner", previousConnEpoch: identity.connEpoch - 1 },
            connection.effect(),
          )
      : initialized;
    if (!started.ok || this.#failed) throw new Error("contract_start_failed");
    return this.threadId;
  }
  #matches(answer: RequestAnswer): boolean {
    const entry = this.#runtime?.requests.lookup(answer.requestKey);
    return (
      entry !== undefined &&
      answer.kind === "decision" &&
      answer.decision === (contractAllows(entry, this.#phase, this.#plan) ? "accept" : "decline")
    );
  }
  #event(event: AgentEvent): void {
    if (event.type === "session.error") {
      if (!this.#closing) this.#fail();
      return;
    }
    if (event.type === "request.opened") {
      const entry = this.#runtime?.requests.lookup(event.requestKey);
      if (!entry) {
        this.#fail();
        return;
      }
      const task = this.#answer(entry);
      this.#answering.add(task);
      void task.then(
        () => {
          this.#answering.delete(task);
          this.#settled();
          return undefined;
        },
        () => this.#fail(),
      );
    }
    if (event.type === "turn.completed" && this.#waiter) this.#waiter.terminal = true;
    this.#settled();
  }
  #settled(): void {
    if (
      this.#waiter?.terminal &&
      this.#answering.size === 0 &&
      this.#runtime?.session.snapshot().openRequests.length === 0
    )
      this.#waiter.done.resolve();
  }
  async #answer(entry: RequestEntry): Promise<void> {
    if (!this.#waiter || !this.#runtime) throw new Error("contract_request_outside_phase");
    if (
      this.#phase === "interrupt" &&
      entry.method === "item/commandExecution/requestApproval" &&
      entry.context.request.command === this.#plan.interruptCommand
    ) {
      this.#waiter.requested.resolve();
      return;
    }
    const allowed = contractAllows(entry, this.#phase, this.#plan);
    const response = await this.#runtime.session.respond(
      { kind: "decision", requestKey: entry.requestKey, decision: allowed ? "accept" : "decline" },
      this.#connection.effect(entry.request.rpcId),
    );
    if (!response.ok || !allowed) this.#fail();
  }
  #checkCommand(line: string): void {
    const frame = decodeEnvelope(line);
    if (frame?.kind !== "notification" || frame.method !== "item/started" || !isPlainObject(frame.params)) return;
    const item = frame.params["item"];
    if (!isPlainObject(item) || item["type"] !== "commandExecution") return;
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
    )
      throw new Error("contract_command_refused");
    this.#seenCommands.set(command, id);
  }
  #collect(direction: "client-to-agent" | "agent-to-client", line: string): void {
    this.#record(direction, line);
    if (this.#collector && this.#phase)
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
  async turn(phase: ContractPhase, prompt: string): Promise<PhaseEvidence> {
    const runtime = this.#runtime;
    if (!runtime?.lifecycle.workReady || this.#failed || this.#waiter) throw new Error("contract_not_ready");
    this.#phase = phase;
    this.#capture = [];
    this.#captureBytes = 0;
    this.#seenCommands.clear();
    this.#collector = new ContractEvidence(
      { threadId: this.threadId, epoch: this.#connection.identity.connEpoch, profileSha256: this.#profile },
      phase,
      new Map([
        [this.#plan.executeCommand, this.#plan.executeMarker],
        [this.#plan.resumeCommand, this.#plan.resumeMarker],
        [this.#plan.deniedCommand, ""],
        [this.#plan.interruptCommand, ""],
      ]),
      () => runtime.requests.snapshot().requests,
    );
    const done = Promise.withResolvers<void>(),
      requested = Promise.withResolvers<void>();
    void done.promise.catch(() => {});
    void requested.promise.catch(() => {});
    const limit = this.#plan.phaseTimeoutMs?.[phase] ?? 120_000;
    const cancel = this.#connection.scheduler.after(limit, () => this.#fail());
    this.#waiter = { done, requested, cancel, terminal: false };
    try {
      const skills = await checkSkills(
        { request: (method, params) => runtime.transport.request(method, params, this.#connection.effect()) },
        this.#plan.cwd,
      );
      if (!skills.ok || this.#failed) {
        this.#fail();
        throw new Error("contract_skills_isolation_failed");
      }
      if (!(await runtime.session.send({ text: prompt }, this.#connection.effect())).ok)
        throw new Error("contract_send_failed");
      if (phase === "interrupt") {
        await requested.promise;
        const cancelled = await runtime.recovery.cancel(this.#connection.effect(), this.#connection.effect());
        if (!cancelled.ok || !cancelled.value.quiescent || !cancelled.value.interrupt.ok)
          throw new Error("contract_cancel_failed");
      }
      await done.promise;
      if (this.#failed) throw new Error("contract_connection_failed");
      const report = this.#collector.report();
      if (this.#scanner)
        this.captures.push({
          scenario: `contract-${phase}`,
          version: "0.177.3",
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
  #stop(): void {
    this.#stopping ??= this.#connection.stop();
    void this.#stopping.catch(() => {});
  }
  #fail(): void {
    this.#provider.abort();
    if (this.#failed) return;
    this.#failed = true;
    this.#waiter?.done.reject(new Error("contract_connection_failed"));
    this.#waiter?.requested.reject(new Error("contract_connection_failed"));
    void this.#runtime?.session.close();
    this.#stop();
  }
  async close(): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    this.#failed = true;
    this.#unsubscribe?.();
    await this.#runtime?.session.close();
    this.#stop();
    await this.#stopping;
  }
}
