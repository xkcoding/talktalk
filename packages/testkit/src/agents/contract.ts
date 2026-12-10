// Agent adapter contract (agent-adapter-contract; overview §2.5): sessions report observations, never
// authorize, never mark a task done, never resend an unknown effect. Protocol imported by path (no
// workspace dependency yet); packages/testkit/src/agents/contract.ts is a byte-identical copy.
import {
  ACTION_KINDS,
  encodeRequestKey,
  type AgentInstanceId,
  type AttemptId,
  type Cancel,
  type Clock,
  type EffectId,
  type Infer,
  type LaneId,
  type RequestKey,
  type RpcId,
  type Scheduler,
  type SendPreconditions,
  type TaskId,
  type Timestamp,
} from "../../../../packages/protocol/src/index.ts";

export type ActionKind = (typeof ACTION_KINDS)[number];

export type AttemptRef = { readonly taskId: TaskId; readonly attemptId: AttemptId; readonly generation: number };

/** Immutable for the life of a session; every event carries it as `origin`. */
export interface SessionIdentity extends AttemptRef {
  readonly laneId: LaneId;
  readonly instanceId: AgentInstanceId;
  /** Supplied by the transport (lane host); never inferred from a vendor thread id. */
  readonly connEpoch: number;
}

/** Structured request identity; `requestKey` is its C0 encoding (numeric and string ids differ). */
export type RequestRef = { readonly laneId: LaneId; readonly connEpoch: number; readonly rpcId: RpcId };

/** Observation origin: one agent line at a lane-journal offset (kept on replay), or a connection's end. */
export type SourceRef =
  | { readonly kind: "journal"; readonly laneId: LaneId; readonly connEpoch: number; readonly journalOffset: number }
  | { readonly kind: "exit"; readonly laneId: LaneId; readonly connEpoch: number };

export interface InstanceConfig {
  readonly instanceId: AgentInstanceId;
  readonly driver: string;
  /** Explicit executable path; discovery never searches agent homes or credential files. */
  readonly executablePath: string;
  readonly model?: string;
  /** Owner opt-in recorded for exactly one untested version. */
  readonly versionOptIn?: { readonly version: string; readonly recordedAt: Timestamp };
}

type Tri = "yes" | "no" | "unknown";
/** Approval coverage per action class; an action class the driver does not list is `unknown`. */
export type Coverage = "gated" | "not_gated" | "unknown";

export interface Capabilities {
  readonly driver: string;
  readonly testedVersions: readonly string[];
  readonly resume: boolean;
  /** Interrupt of the active turn. */
  readonly cancel: boolean;
  readonly structuredQuestions: boolean;
  readonly approvalCoverage: Readonly<Partial<Record<ActionKind, Coverage>>>;
  readonly ownSandbox: Tri;
  /** Runs inside the lane's outer sandbox. */
  readonly outerSandbox: Tri;
  readonly configIsolation: "enforced" | "partial" | "none" | "unknown";
  readonly toolDenialEndsTurn: Tri;
}

/** Facts discovery observed; probing never reads the agent's credential files. */
export type DiscoveryProbe = { readonly installed: boolean; readonly loggedIn: boolean; readonly version?: string };

type VersionStatus = "tested" | "opted_in" | "untested" | "unknown";
type ReadinessStatus = "ready" | "untested" | "not_installed" | "not_logged_in";

export interface Readiness {
  readonly instanceId: AgentInstanceId;
  readonly status: ReadinessStatus;
  readonly versionStatus: VersionStatus;
  readonly detectedVersion?: string;
  /** Action classes the agent cannot gate; shown at dispatch even after a version opt-in. */
  readonly coverageGaps: readonly ActionKind[];
}

export function coverageOf(capabilities: Capabilities, kind: ActionKind): Coverage {
  return capabilities.approvalCoverage[kind] ?? "unknown";
}

/** Every action class the agent does not declare as gated (unknown counts as a gap). */
export function coverageGaps(capabilities: Capabilities): ActionKind[] {
  return ACTION_KINDS.filter((kind) => coverageOf(capabilities, kind) !== "gated");
}

export function versionStatus(capabilities: Capabilities, instance: InstanceConfig, detected?: string): VersionStatus {
  if (detected === undefined) return "unknown";
  if (capabilities.testedVersions.includes(detected)) return "tested";
  return instance.versionOptIn?.version === detected ? "opted_in" : "untested";
}

export function readinessFrom(instance: InstanceConfig, capabilities: Capabilities, probe: DiscoveryProbe): Readiness {
  const version = versionStatus(capabilities, instance, probe.version);
  const status: ReadinessStatus = !probe.installed
    ? "not_installed"
    : !probe.loggedIn
      ? "not_logged_in"
      : version === "tested" || version === "opted_in"
        ? "ready"
        : "untested";
  return {
    instanceId: instance.instanceId,
    status,
    versionStatus: version,
    ...(probe.version === undefined ? {} : { detectedVersion: probe.version }),
    coverageGaps: coverageGaps(capabilities),
  };
}

export const REFUSAL_CODES = [
  "unsupported",
  "invalid_origin",
  "not_ready",
  "busy",
  "transport_lost",
  "protocol_error",
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

/** `reason` is an open-ended slug (callers branch on `code`); refused answers keep their `requestKey`. */
export type Refusal = Readonly<{ code: RefusalCode; reason: string; requestKey?: RequestKey }>;

export type OpResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: Refusal };

export const refuse = (code: RefusalCode, reason: string, requestKey?: RequestKey): OpResult<never> => ({
  ok: false,
  refusal: requestKey === undefined ? { code, reason } : { code, reason, requestKey },
});

/** The lane host took the bytes. This is not an acknowledgement by the agent. */
export type WriteAccepted = { readonly delivery: "accepted_locally"; readonly outboxId: EffectId };

/** The caller's effect context; an answer also carries its requestKey and request state (`sending`). */
export interface EffectContext {
  readonly outboxId: EffectId;
  readonly claimEpoch: number;
  readonly attempt: AttemptRef;
  readonly laneId: LaneId;
  readonly connEpoch: number;
  readonly preconditions: Infer<typeof SendPreconditions>;
}

/** Rejects an effect context that does not belong to this session; `undefined` when it does. */
export function checkOrigin(identity: SessionIdentity, ctx: EffectContext): Refusal | undefined {
  if (ctx.attempt.taskId !== identity.taskId || ctx.attempt.attemptId !== identity.attemptId)
    return { code: "invalid_origin", reason: "attempt_mismatch" };
  if (ctx.attempt.generation !== identity.generation || ctx.preconditions.attemptGeneration !== identity.generation)
    return { code: "invalid_origin", reason: "generation_mismatch" };
  if (ctx.laneId !== identity.laneId) return { code: "invalid_origin", reason: "lane_mismatch" };
  if (ctx.connEpoch !== identity.connEpoch) return { code: "invalid_origin", reason: "epoch_mismatch" };
  return undefined;
}

/** An answer is written only while the core holds its approval/question in `sending` (send gate). */
export function requestStateOk(kind: "approval" | "question", ctx: EffectContext): boolean {
  return (kind === "approval" ? ctx.preconditions.approvalState : ctx.preconditions.questionState) === "sending";
}

/** The request key of a wire request; an unsafe numeric id is refused, never rounded. */
export function requestKeyOf(ref: RequestRef): OpResult<RequestKey> {
  try {
    return { ok: true, value: encodeRequestKey(ref.laneId, ref.connEpoch, ref.rpcId) };
  } catch {
    return refuse("protocol_error", "unsafe_request_id");
  }
}

/** Decisions the core ever sends; `decline` is always allowed, `accept` only if offered. */
export type AgentDecision = "accept" | "decline";

export function decisionAllowed(available: readonly string[] | undefined, decision: AgentDecision): boolean {
  return decision === "decline" || available === undefined || available.includes(decision);
}

/** The final write gate (lane host relay): checks preconditions and serializes writes. A rejected
 * promise means the outcome is unknown; the adapter never resends it. */
export interface WritePort {
  write(line: string, ctx: EffectContext): Promise<WriteReceipt>;
}
export type WriteReceipt =
  | { readonly written: true }
  | { readonly written: false; readonly reason: "stale_claim" | "superseded" | "lane_closed" };

export type KillReport = { readonly killed: number; readonly pids: readonly number[] };

/** Implemented by the lane host (C7); the only way an adapter reaches the lane's processes. */
export interface LaneControlPort {
  /** Real path of the agent executable, pinned at lane start; never re-resolved. */
  readonly agentRealPath: string;
  /** Pids of command processes the agent started that are still running (the lane's process tree). */
  commandProcesses(): Promise<readonly number[]>;
  /** Kills the processes the agent started for commands; the agent and its stdio stay alive. */
  killCommandTree(): Promise<KillReport>;
}

export type SessionPorts = { readonly clock: Clock; readonly write: WritePort; readonly laneControl: LaneControlPort };

export const EVENT_TYPES = [
  "session.started",
  "session.resumed",
  "turn.started",
  "message.delta",
  "message.completed",
  "item.started",
  "item.completed",
  "request.opened",
  "request.resolved",
  "question.asked",
  "plan.updated",
  "usage",
  "turn.completed",
  "session.error",
  "process.exited",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export type EffectOp = "send" | "respond" | "interrupt" | "resume";

export type InFlightEffect = Readonly<{ outboxId: EffectId; op: EffectOp; outcome: "written" | "unknown" }>;

export interface LifecycleSnapshot {
  readonly state: "starting" | "idle" | "turn_requested" | "turn_active" | "closed";
  readonly activeTurnId?: string;
  readonly openItems: readonly string[];
  readonly openRequests: readonly RequestKey[];
  /** Effects written (or with an unknown write outcome) and not yet observed; never resent. */
  readonly inFlight: readonly InFlightEffect[];
}

export type ItemStatus = "completed" | "failed" | "declined" | "interrupted" | "unknown";
type UsageCounter = "inputTokens" | "cachedInputTokens" | "outputTokens" | "reasoningTokens" | "totalTokens";

interface Payloads {
  "session.started": { sessionId: string; threadId?: string; readiness: Readiness; capabilities: Capabilities };
  "session.resumed": { sessionId: string; threadId: string; connEpoch: number };
  "turn.started": { threadId?: string; turnId: string };
  "message.delta": { messageId: string; itemId?: string; turnId: string; delta: string };
  "message.completed": { messageId: string; itemId?: string; turnId: string; text: string };
  "item.started": { itemId: string; turnId: string; kind: string; detail?: string };
  /** `vendorStatus` is the agent's word; `status` never turns declined into completed. */
  "item.completed": { itemId: string; turnId: string; status: ItemStatus; vendorStatus: string; outcome?: string };
  "request.opened": {
    requestKey: RequestKey;
    request: RequestRef;
    method: string;
    kind: string;
    action: { kind: ActionKind; summary?: string };
    itemId?: string;
    threadId?: string;
    turnId?: string;
    availableDecisions?: readonly string[];
  };
  "request.resolved": {
    requestKey: RequestKey;
    resolution: "answered" | "cleared" | "ambiguous";
    delivery?: { outboxId: EffectId; claimEpoch: number };
  };
  "question.asked": {
    requestKey: RequestKey;
    request: RequestRef;
    questions: readonly { id: string; text: string; options: readonly string[] }[];
    itemId?: string;
    turnId?: string;
  };
  "plan.updated": { turnId: string; steps: readonly { step: string; status: string }[] };
  /** Counters the agent did not report are absent, never zero. */
  usage: { turnId?: string; threadId?: string; counters: Partial<Record<UsageCounter, number>> };
  "turn.completed": { turnId: string; status: "completed" | "failed" | "interrupted" | "unknown"; error?: string };
  "session.error": {
    code: "transport_lost" | "protocol_error" | "agent_error";
    affected?: { turnId?: string; requestKey?: RequestKey; itemId?: string; clientRequestId?: RpcId };
    detail: string;
    recoverable: boolean;
    lastKnown?: LifecycleSnapshot;
  };
  "process.exited": { code: number | null; signal: string | null; activeTurnId?: string; openItems: readonly string[] };
}

export type AgentEvent = {
  readonly [T in EventType]: Readonly<Payloads[T]> & {
    readonly type: T;
    readonly origin: SessionIdentity;
    /** From the injected clock. */
    readonly observedAt: Timestamp;
    readonly source: SourceRef;
    /** Resumed history: not new turn or request work. */
    readonly historical?: true;
    /** Vendor method name; never drives authorization. */
    readonly vendor?: string;
  };
}[EventType];
export type EventOf<T extends EventType> = Extract<AgentEvent, { readonly type: T }>;

export type TurnInput = { readonly text: string };

export type RequestAnswer =
  | { readonly requestKey: RequestKey; readonly kind: "decision"; readonly decision: AgentDecision }
  | Readonly<{ requestKey: RequestKey; kind: "answers"; answers: Readonly<Record<string, readonly string[]>> }>;

/** Resume needs an explicit caller instruction and a new connection epoch. */
export type ResumeInstruction = Readonly<{
  threadId: string;
  by: "owner" | "recovery_policy";
  previousConnEpoch: number;
}>;

/**
 * One session per lane attempt. `send` starts a new turn (no steering); `respond` refuses unless
 * requestStateOk; `interrupt` resolves on submission, the outcome is a later `turn.completed`;
 * `close` stops the transport and is neither a task cancel nor evidence of success.
 */
export interface AgentSession {
  readonly identity: SessionIdentity;
  send(input: TurnInput, ctx: EffectContext): Promise<OpResult<WriteAccepted>>;
  respond(answer: RequestAnswer, ctx: EffectContext): Promise<OpResult<WriteAccepted>>;
  interrupt(ctx: EffectContext): Promise<OpResult<WriteAccepted>>;
  resume(instruction: ResumeInstruction, ctx: EffectContext): Promise<OpResult<WriteAccepted>>;
  close(): Promise<LifecycleSnapshot>;
  snapshot(): LifecycleSnapshot;
}

export interface StartRequest {
  readonly instance: InstanceConfig;
  readonly identity: SessionIdentity;
  readonly ports: SessionPorts;
  /** Receives every event of the session in source order, from the first one. */
  readonly onEvent: (event: AgentEvent) => void;
}

export interface AgentDriver {
  readonly kind: string;
  capabilities(): Capabilities;
  /** Readiness facts only; never starts a task or mutates state. */
  discover(instance: InstanceConfig): Promise<Readiness>;
  start(request: StartRequest): Promise<OpResult<AgentSession>>;
}

/** A step the adapter saw take effect: the agent's confirming response, never local acceptance. */
export type Confirmed = Readonly<{ confirmedBy: string }>;

/** Each step resolves only after the adapter observed its effect, so the process check comes after. */
export interface CancelSteps {
  /** Interrupts and resolves with the observed terminal event of the turn. */
  readonly interrupt: () => Promise<OpResult<EventOf<"turn.completed">>>;
  /** Dialect step that stops background commands, when the agent has one. */
  readonly clean?: () => Promise<OpResult<Confirmed>>;
  /** The adapter's own view (open command items); the lane's process list is checked as well. */
  readonly commandsRunning: () => boolean;
}

export interface CancelReport {
  readonly interrupt: OpResult<EventOf<"turn.completed">>;
  readonly clean?: OpResult<Confirmed>;
  readonly killed?: KillReport;
}

type Bound = { readonly scheduler: Scheduler; readonly stepTimeoutMs: number };

/** The step's result; `step_failed` if it throws or rejects; `step_timeout` once the bound passed. */
async function within<T>(run: () => Promise<OpResult<T>>, bound: Bound): Promise<OpResult<T>> {
  const step = Promise.resolve()
    .then(run)
    .catch(() => refuse("transport_lost", "step_failed"));
  const timers: Cancel[] = [];
  const timeout = new Promise<OpResult<T>>((resolve) =>
    timers.push(bound.scheduler.after(bound.stepTimeoutMs, () => resolve(refuse("transport_lost", "step_timeout")))),
  );
  try {
    return await Promise.race([step, timeout]);
  } finally {
    for (const cancel of timers) cancel();
  }
}

/** Bounded interrupt and clean, then the lane's kill if the adapter or the lane sees a command left. */
export async function cancelWithFallback(
  steps: CancelSteps,
  lane: LaneControlPort,
  bound: Bound,
): Promise<CancelReport> {
  const interrupt = await within(steps.interrupt, bound);
  const clean = steps.clean === undefined ? undefined : await within(steps.clean, bound);
  const report = clean === undefined ? { interrupt } : { interrupt, clean };
  const running = steps.commandsRunning() || (await lane.commandProcesses()).length > 0;
  return running ? { ...report, killed: await lane.killCommandTree() } : report;
}
