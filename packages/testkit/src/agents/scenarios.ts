// Session runs for tests: one driver, deterministic ports, an event log and the caller's contexts.
// `startWith` takes any AgentDriver (a real adapter's driver too); `startRun` uses the fake driver.
import { isRequestKey, newId, type RequestKey } from "../../../../packages/protocol/src/index.ts";
import type {
  AgentDriver,
  AgentSession,
  EffectContext,
  InstanceConfig,
  OpResult,
  SessionIdentity,
  WriteAccepted,
  WritePort,
} from "./contract.ts";
import { ScriptedLaneControl } from "./lane-control.ts";
import {
  counterIds,
  effectContext,
  EventLog,
  RecordingWritePort,
  testIdentity,
  testInstance,
  virtualClock,
  VirtualScheduler,
} from "./ports.ts";
import type { Script } from "./script.ts";
import { FakeDriver, type FakeDriverOptions, type FakeMode, type FakeSession } from "./session.ts";

export interface Run<S extends AgentSession = FakeSession> {
  readonly identity: SessionIdentity;
  readonly session: S;
  readonly log: EventLog;
  readonly writes: RecordingWritePort;
  readonly scheduler: VirtualScheduler;
  readonly lane: ScriptedLaneControl;
  /** Every operation result, in call order. */
  readonly results: OpResult<WriteAccepted>[];
  ctx(overrides?: Partial<EffectContext>): EffectContext;
  /** The caller's context for answering `requestKey` (state precondition `sending`). */
  answerCtx(requestKey: RequestKey, kind?: "approval" | "question"): EffectContext;
  record(result: Promise<OpResult<WriteAccepted>>): Promise<OpResult<WriteAccepted>>;
}

export interface RunPorts {
  readonly identity?: SessionIdentity;
  readonly writes?: RecordingWritePort;
  /** A write gate to use instead of `writes` (e.g. one whose outcome the test releases later). */
  readonly gate?: WritePort;
  readonly scheduler?: VirtualScheduler;
  /** The driver's instance configuration (default: the fake test instance). */
  readonly instance?: InstanceConfig;
}

export interface StartOptions extends RunPorts, Partial<Omit<FakeDriverOptions, "mode" | "scheduler">> {}

/** Starts one session on `driver`; throws if the driver refuses (refusals are tested separately). */
export async function startWith(driver: AgentDriver, options: RunPorts = {}): Promise<Run<AgentSession>> {
  const scheduler = options.scheduler ?? new VirtualScheduler();
  const identity = options.identity ?? testIdentity();
  const writes = options.writes ?? new RecordingWritePort();
  const lane = new ScriptedLaneControl({ resolveAgentPath: () => "/opt/fake/libexec/fake-agent-1.0.0" });
  const log = new EventLog();
  writes.observe(() => log.events.length);
  const started = await driver.start({
    instance: options.instance ?? testInstance(identity),
    identity,
    ports: { clock: virtualClock(scheduler), write: options.gate ?? writes, laneControl: lane },
    onEvent: log.push,
  });
  if (!started.ok) throw new Error(`driver refused: ${started.refusal.reason}`);
  const results: OpResult<WriteAccepted>[] = [];
  const ids = counterIds();
  const ctx = (overrides: Partial<EffectContext> = {}) =>
    effectContext(identity, { outboxId: newId("effect", ids), ...overrides });
  return {
    identity,
    session: started.value,
    log,
    writes,
    scheduler,
    lane,
    results,
    ctx,
    answerCtx: (requestKey, kind = "approval") => {
      const state = kind === "approval" ? { approvalState: "sending" as const } : { questionState: "sending" as const };
      const preconditions = {
        controlVersion: 1,
        attemptGeneration: identity.generation,
        mandateVersion: 1,
        requestKey,
      };
      return ctx({ preconditions: { ...preconditions, ...state } });
    },
    record: async (result) => {
      const settled = await result;
      results.push(settled);
      return settled;
    },
  };
}

/** Starts one fake session in `mode`. */
export async function startRun(mode: FakeMode, agent: Script, options: StartOptions = {}): Promise<Run> {
  const scheduler = options.scheduler ?? new VirtualScheduler();
  const driver = new FakeDriver({ ...options, mode, scheduler, script: options.script ?? agent });
  const run = await startWith(driver, { ...options, scheduler });
  const session = driver.sessions[0];
  if (session === undefined) throw new Error("fake driver started no session");
  return { ...run, session };
}

export async function requestKeyOfNext(
  run: Run<AgentSession>,
  type: "request.opened" | "question.asked",
): Promise<RequestKey> {
  const event = await run.log.until(type);
  const key = "requestKey" in event ? event.requestKey : undefined;
  if (!isRequestKey(key)) throw new Error(`${type} without a request key`);
  return key;
}
