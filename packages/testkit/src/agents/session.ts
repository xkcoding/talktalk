// Fake driver and session for the fake dialect, in two modes over one engine and one normalizer:
// `in-process` (no byte I/O) and `stdio` (a local Bun child). Neither mode makes a policy decision:
// it encodes the caller's supplied decision and reports what it observed.
import { parseRequestKey, type EffectId, type RequestKey } from "../../../../packages/protocol/src/index.ts";
import {
  checkOrigin,
  decisionAllowed,
  readinessFrom,
  refuse,
  requestStateOk,
  type AgentDriver,
  type AgentEvent,
  type AgentSession,
  type Capabilities,
  type DiscoveryProbe,
  type EffectOp,
  type EffectContext,
  type InstanceConfig,
  type LifecycleSnapshot,
  type OpResult,
  type Readiness,
  type RequestAnswer,
  type ResumeInstruction,
  type SessionIdentity,
  type SessionPorts,
  type StartRequest,
  type TurnInput,
  type WriteAccepted,
} from "./contract.ts";
import { Normalizer } from "./normalizer.ts";
import type { VirtualScheduler } from "./ports.ts";
import type { Script, ScriptFailure } from "./script.ts";
import { InProcessTransport, StdioTransport, type Transport } from "./transport.ts";

export type FakeMode = "in-process" | "stdio";

export const FAKE_CAPABILITIES: Capabilities = {
  driver: "fake",
  testedVersions: ["1.0.0"],
  resume: true,
  cancel: true,
  structuredQuestions: true,
  approvalCoverage: { exec: "gated", write: "gated", network: "gated", create: "not_gated" },
  ownSandbox: "no",
  outerSandbox: "yes",
  configIsolation: "enforced",
  toolDenialEndsTurn: "no",
};

/** The fake dialect's wire methods per capability (an audit flags them when the capability is off). */
export const FAKE_CAPABILITY_METHODS = {
  send: ["turn/start"],
  resume: ["session/resume"],
  cancel: ["turn/interrupt"],
} as const;

export interface FakeDriverOptions {
  readonly mode: FakeMode;
  readonly scheduler: VirtualScheduler;
  /** The agent side for each session (by identity, so one driver can serve several lanes). */
  readonly script: Script | ((identity: SessionIdentity) => Script);
  readonly capabilities?: Capabilities;
  /** Scripted discovery facts; the fake never executes or inspects `executablePath`. */
  readonly probe?: (instance: InstanceConfig) => DiscoveryProbe;
  /** Stdio only: split every agent line into chunks of this many bytes. */
  readonly chunkSize?: number;
  /** Stdio only, negative controls: the command to spawn instead of the fake child. */
  readonly command?: readonly string[];
}

const accepted = (outboxId: EffectId): OpResult<WriteAccepted> => ({
  ok: true,
  value: { delivery: "accepted_locally", outboxId },
});

export class FakeSession implements AgentSession {
  readonly identity: SessionIdentity;
  readonly transport: Transport;
  readonly #ports: SessionPorts;
  readonly #capabilities: Capabilities;
  readonly #state: Normalizer;
  readonly #turnWaiters: (() => void)[] = [];
  #nextId = 1;

  constructor(
    request: StartRequest,
    options: FakeDriverOptions,
    start: { readonly readiness: Readiness; readonly capabilities: Capabilities },
  ) {
    this.identity = request.identity;
    this.#ports = request.ports;
    this.#capabilities = start.capabilities;
    const emit = (event: AgentEvent): void => {
      request.onEvent(event);
      if (event.type === "turn.completed" || event.type === "process.exited")
        for (const resolve of this.#turnWaiters.splice(0)) resolve();
    };
    this.#state = new Normalizer(request.identity, request.ports.clock, start, emit);
    const script = typeof options.script === "function" ? options.script(request.identity) : options.script;
    const transportOptions = {
      script,
      scheduler: options.scheduler,
      laneId: request.identity.laneId,
      connEpoch: request.identity.connEpoch,
      sink: {
        line: (text: string, source: Parameters<Normalizer["inbound"]>[1]) => this.#state.inbound(text, source),
        malformed: (detail: string, source: Parameters<Normalizer["inbound"]>[1]) =>
          this.#state.malformed(source, detail),
        exit: (code: number | null, signal: string | null) => this.#state.exit(code, signal),
      },
    };
    this.transport =
      options.mode === "in-process"
        ? new InProcessTransport(transportOptions)
        : new StdioTransport({
            ...transportOptions,
            ...(options.chunkSize === undefined ? {} : { chunkSize: options.chunkSize }),
            ...(options.command === undefined ? {} : { command: options.command }),
          });
  }

  get failures(): readonly ScriptFailure[] {
    return this.transport.failures;
  }

  snapshot(): LifecycleSnapshot {
    return this.#state.snapshot();
  }

  /** Command items still open (the fake's view of running command processes). */
  commandsRunning(): boolean {
    return [...this.#state.items.values()].includes("command");
  }

  #precheck(ctx: EffectContext): OpResult<never> | undefined {
    if (this.#state.closed) return refuse("transport_lost", "closed");
    const origin = checkOrigin(this.identity, ctx);
    return origin === undefined ? undefined : { ok: false, refusal: origin };
  }

  /** Writes through the caller's gate; an unknown outcome is recorded and never resent. */
  async #write(
    frame: { readonly id: number | string; readonly method?: string; readonly [field: string]: unknown },
    ctx: EffectContext,
    op: EffectOp,
    once: boolean,
    onAccepted?: () => void,
    answer?: { readonly key: RequestKey; readonly settled: () => boolean },
  ): Promise<OpResult<WriteAccepted>> {
    const line = JSON.stringify(frame);
    const effects = this.#state.effects;
    // An unknown outcome blocks only further effects on the same target: the turn for send, the
    // session for resume, the one request for an answer.
    const target = answer === undefined ? op : `request:${answer.key}`; // typed key: n0 and sMA differ
    if (effects.has(ctx.outboxId)) return refuse("busy", "effect_already_sent");
    if (once && [...effects.values()].some((effect) => effect.target === target && effect.outcome === "unknown"))
      return refuse("busy", "outcome_unknown");
    // The agent may settle the target (e.g. resolve the request) while the write is pending: then
    // there is nothing left to confirm, and recording the effect would leak it forever.
    // A request whose write outcome is unknown may still reach the agent, so its response must
    // find the pending client request and settle it.
    const track = (outcome: "written" | "unknown") => {
      if (once && answer?.settled() !== true) effects.set(ctx.outboxId, { op, outcome, target });
      if (frame.method !== undefined && typeof frame.id === "number" && op !== "respond")
        this.#state.clientRequests.set(frame.id, { op, outboxId: ctx.outboxId });
    };
    try {
      const receipt = await this.#ports.write.write(line, ctx);
      if (!receipt.written)
        return refuse(receipt.reason === "lane_closed" ? "transport_lost" : "invalid_origin", receipt.reason);
    } catch {
      track("unknown");
      return refuse("transport_lost", "write_outcome_unknown");
    }
    track("written");
    onAccepted?.();
    this.transport.deliver(line);
    return accepted(ctx.outboxId);
  }

  async send(input: TurnInput, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    const refused = this.#precheck(ctx);
    if (refused !== undefined) return refused;
    if (!this.#state.started) return refuse("not_ready", "session_not_started");
    const sending = [...this.#state.effects.values()].some((effect) => effect.op === "send");
    if (this.#state.activeTurnId !== undefined || this.#state.turnRequested || sending)
      return refuse("busy", "turn_active");
    this.#state.turnRequested = true;
    const result = await this.#write(
      { id: this.#nextId++, method: "turn/start", params: { input } },
      ctx,
      "send",
      true,
    );
    if (!result.ok && result.refusal.reason !== "write_outcome_unknown") this.#state.turnRequested = false;
    return result;
  }

  /** Every refusal carries the request key, so the caller can record a superseded audit result. */
  async respond(answer: RequestAnswer, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    const result = await this.#respond(answer, ctx);
    if (result.ok || result.refusal.requestKey !== undefined) return result;
    return { ok: false, refusal: { ...result.refusal, requestKey: answer.requestKey } };
  }

  async #respond(answer: RequestAnswer, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    const refused = this.#precheck(ctx);
    if (refused !== undefined) return refused;
    const key = answer.requestKey;
    if (ctx.preconditions.requestKey !== key) return refuse("invalid_origin", "request_precondition_mismatch", key);
    const parsed = parseRequestKey(key);
    if (parsed?.laneId !== this.identity.laneId) return refuse("invalid_origin", "lane_mismatch", key);
    if (parsed.connEpoch !== this.identity.connEpoch) return refuse("invalid_origin", "epoch_mismatch", key);
    const entry = this.#state.requests.get(key);
    if (entry === undefined)
      return refuse("invalid_origin", this.#state.resolved.has(key) ? "request_cleared" : "request_unknown", key);
    if (entry.state !== "open") return refuse("invalid_origin", "request_answered", key);
    if ((answer.kind === "decision") !== (entry.kind === "approval"))
      return refuse("protocol_error", "answer_kind_mismatch", key);
    // The send gate marks the approval/question `sending` when it puts the answer in flight.
    if (!requestStateOk(entry.kind, ctx)) return refuse("invalid_origin", "request_state_mismatch", key);
    if (answer.kind === "decision" && !decisionAllowed(entry.availableDecisions, answer.decision))
      return refuse("unsupported", "decision_unavailable", key);
    const result = answer.kind === "decision" ? { decision: answer.decision } : { answers: answer.answers };
    // Claimed before the write so a concurrent answer is refused; answered (with delivery evidence)
    // only once the gate accepted the line, before it reaches the agent.
    entry.state = "sending";
    entry.outboxId = ctx.outboxId;
    const written = await this.#write(
      { id: entry.ref.rpcId, result },
      ctx,
      "respond",
      true,
      () => {
        entry.state = "answered";
        entry.delivery = { outboxId: ctx.outboxId, claimEpoch: ctx.claimEpoch };
      },
      { key, settled: () => this.#state.resolved.has(key) },
    );
    if (!written.ok) entry.state = written.refusal.reason === "write_outcome_unknown" ? "ambiguous" : "open";
    return written;
  }

  async interrupt(ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    const refused = this.#precheck(ctx);
    if (refused !== undefined) return refused;
    if (!this.#capabilities.cancel) return refuse("unsupported", "cancel_unsupported");
    const turnId = this.#state.activeTurnId;
    if (turnId === undefined) return refuse("not_ready", "no_active_turn");
    return this.#write({ id: this.#nextId++, method: "turn/interrupt", params: { turnId } }, ctx, "interrupt", false);
  }

  async resume(instruction: ResumeInstruction, ctx: EffectContext): Promise<OpResult<WriteAccepted>> {
    const refused = this.#precheck(ctx);
    if (refused !== undefined) return refused;
    if (!this.#capabilities.resume) return refuse("unsupported", "resume_unsupported");
    if (instruction.previousConnEpoch >= this.identity.connEpoch) return refuse("invalid_origin", "epoch_reused");
    const frame = { id: this.#nextId++, method: "session/resume", params: { threadId: instruction.threadId } };
    return this.#write(frame, ctx, "resume", true);
  }

  async close(): Promise<LifecycleSnapshot> {
    if (!this.#state.closed) {
      this.#state.closing = true;
      await this.transport.close();
    }
    return this.#state.snapshot();
  }
}

export class FakeDriver implements AgentDriver {
  readonly kind = "fake";
  readonly #options: FakeDriverOptions;
  /** Every session this driver started. */
  readonly sessions: FakeSession[] = [];

  constructor(options: FakeDriverOptions) {
    this.#options = options;
  }

  capabilities(): Capabilities {
    return this.#options.capabilities ?? FAKE_CAPABILITIES;
  }

  discover(instance: InstanceConfig): Promise<Readiness> {
    const probe = this.#options.probe?.(instance) ?? { installed: true, loggedIn: true, version: "1.0.0" };
    return Promise.resolve(readinessFrom(instance, this.capabilities(), probe));
  }

  async start(request: StartRequest): Promise<OpResult<AgentSession>> {
    if (request.identity.instanceId !== request.instance.instanceId)
      return refuse("invalid_origin", "instance_mismatch");
    const readiness = await this.discover(request.instance);
    if (readiness.status !== "ready") return refuse("not_ready", readiness.status);
    const session = new FakeSession(request, this.#options, { readiness, capabilities: this.capabilities() });
    this.sessions.push(session);
    session.transport.start();
    return { ok: true, value: session };
  }
}
