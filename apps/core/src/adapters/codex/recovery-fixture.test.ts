import {
  effectContext,
  RecordingWritePort,
  testIdentity,
  VirtualScheduler,
  virtualClock,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import type { AgentEvent, EffectContext, SessionIdentity, SourceRef, WritePort } from "../contract.ts";
import { decisionPorts } from "./decisions.ts";
import { JournalRpc } from "./journal-rpc.ts";
import { CodexLifecycle } from "./lifecycle.ts";
import { CodexPolicy } from "./policy.ts";
import { CodexProtocolGuard } from "./protocol-guard.ts";
import { readinessFixture } from "./readiness-fixture.test.ts";
import { CodexRecovery } from "./recovery.ts";
import type { RequestSnapshot } from "./request-state.ts";
import { CodexRequests } from "./requests.ts";
import { CodexResolution } from "./resolution.ts";
import { CodexSession } from "./session.ts";
import { CodexTransport } from "./transport.ts";

class RecoveryStore {
  saved: RequestSnapshot | undefined;
  readonly history: RequestSnapshot[] = [];
  readonly events: AgentEvent[] = [];
  load() {
    return Promise.resolve(structuredClone(this.saved));
  }
  commit(revision: number, next: RequestSnapshot, events: readonly AgentEvent[]) {
    if (revision !== (this.saved?.revision ?? 0)) return Promise.resolve(false);
    this.saved = structuredClone(next);
    this.history.push(this.saved);
    this.events.push(...structuredClone(events));
    return Promise.resolve(true);
  }
}
export const recoveryThread = {
  thread: { id: "thread", cwd: "/lane", turns: [] },
  cwd: "/lane",
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
  sandbox: { type: "readOnly", networkAccess: false },
};
export async function recoveryFixture(
  identity = testIdentity(),
  store = new RecoveryStore(),
  initialize = true,
  versionStatus: "tested" | "untested" = "tested",
) {
  const scheduler = new VirtualScheduler(),
    write = new RecordingWritePort(),
    events: AgentEvent[] = [];
  const control = {
    commands: [] as number[],
    kills: 0,
    keepAfterKill: false,
    answersCurrent: true,
    decision: "accept" as "accept" | "decline",
    isolation: true,
    writePort: undefined as WritePort | undefined,
    onWrite: undefined as ((frame: Record<string, unknown>) => void) | undefined,
  };
  const order: string[] = [],
    waiting = new Map<number, () => void>();
  let offset = 0,
    session: CodexSession | undefined,
    recovery: CodexRecovery | undefined;
  const source = (journalOffset = ++offset): SourceRef => ({
    kind: "journal",
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    journalOffset,
  });
  const publish = (event: AgentEvent) => {
    events.push(event);
    recovery?.observe(event);
  };
  const book = await CodexRequests.open({
    identity,
    store,
    clock: virtualClock(scheduler),
    redact: (value) => value.replaceAll("synthetic-secret", "[redacted]"),
    onEvent: publish,
  });
  if (!book.ok) throw new Error("fixture_store_failed");
  const transport = new CodexTransport({
    identity,
    scheduler,
    write: {
      write: (line, ctx) => {
        const result = (control.writePort ?? write).write(line, ctx);
        const frame: Record<string, unknown> = JSON.parse(line);
        order.push(typeof frame["method"] === "string" ? frame["method"] : "response");
        waiting.get(write.attempts.length)?.();
        control.onWrite?.(frame);
        return result;
      },
    },
    onRequest: () => {},
    onNotification: () => {},
    onError: () => {},
  });
  const rpc = new JournalRpc(transport, identity, (frame, origin) => session?.observe(frame, origin));
  const policy = CodexPolicy.from(
    identity,
    { validated: true, laneId: identity.laneId, connEpoch: identity.connEpoch, agentRealPath: "/approved/codex" },
    { cwd: "/lane", approvalPolicy: "on-request" },
  );
  if (!policy.ok) throw new Error("fixture_policy_failed");
  const isolation = {
    ready: false,
    beforeThread: () => {
      order.push("isolation-before");
      return Promise.resolve(
        control.isolation
          ? { ok: true as const, value: true as const }
          : { ok: false as const, refusal: { code: "not_ready" as const, reason: "isolation_failed" } },
      );
    },
    afterThread: (threadId: string) => {
      order.push(`isolation-after:${threadId}`);
      isolation.ready = control.isolation;
      return Promise.resolve(
        control.isolation
          ? { ok: true as const, value: true as const }
          : { ok: false as const, refusal: { code: "not_ready" as const, reason: "isolation_failed" } },
      );
    },
    observe: (_frame: import("./envelope.ts").Envelope) => Promise.resolve(false),
  };
  const lifecycle = new CodexLifecycle({
    identity,
    rpc,
    policy: policy.value,
    isolation,
    clock: virtualClock(scheduler),
    readiness: await readinessFixture(
      identity,
      "/lane",
      "on-request",
      versionStatus === "tested" ? "0.177.3" : "9.0.0",
    ),
    capabilities: {
      driver: "codex",
      testedVersions: ["0.177.3"],
      resume: true,
      cancel: true,
      structuredQuestions: true,
      approvalCoverage: {},
      ownSandbox: "no",
      outerSandbox: "yes",
      configIsolation: "enforced",
      toolDenialEndsTurn: "unknown",
    },
    redact: (value) => value.replaceAll("synthetic-secret", "[redacted]"),
    onEvent: publish,
  });
  recovery = new CodexRecovery({
    identity,
    scheduler,
    stepTimeoutMs: 1000,
    lifecycle,
    rpc,
    lane: {
      agentRealPath: "/approved/codex",
      commandProcesses: () => Promise.resolve(control.commands),
      killCommandTree: () => {
        order.push("kill");
        control.kills += 1;
        const pids = [...control.commands];
        if (!control.keepAfterKill) control.commands = [];
        return Promise.resolve({ killed: pids.length, pids });
      },
    },
    supersedeQueued: async () => {
      order.push("supersede-queued");
      control.answersCurrent = false;
      for (const entry of book.value.snapshot().requests.filter((request) => request.state === "queued"))
        await book.value.transition(entry.requestKey, entry.requestVersion, (current) => {
          const { effect, authorizedDecision: _decision, ...open } = current;
          return {
            ok: true,
            value: {
              ...open,
              state: "open",
              refusedEffects: [...(current.refusedEffects ?? []), ...(effect ? [effect.outboxId] : [])],
            },
          };
        });
      return { ok: true, value: true };
    },
  });
  const resolution = new CodexResolution(
    book.value,
    identity,
    decisionPorts({
      current: () => Promise.resolve(control.answersCurrent),
      authorize: () =>
        Promise.resolve({ ok: true, value: { kind: "decision", by: "owner", decision: control.decision } }),
      write: async (entry, ctx, result) => {
        if (!control.answersCurrent) return { written: false };
        const written = await transport.respond(entry.request.rpcId, result, ctx);
        // Mirror session-runtime.ts: transport loss cannot prove the host refused the write.
        if (!written.ok && written.refusal.code === "transport_lost") throw new Error("response_outcome_unknown");
        if (!written.ok) return { written: false };
        return {
          written: true,
          evidence: {
            requestKey: entry.requestKey,
            outboxId: ctx.outboxId,
            claimEpoch: ctx.claimEpoch,
            requestVersion: entry.requestVersion,
            source: source(),
          },
        };
      },
    }),
  );
  session = new CodexSession({
    identity,
    lifecycle,
    requests: book.value,
    resolution,
    recovery,
    rpc,
    transport,
    stop: () => {
      order.push("host-stop");
    },
    protocol: new CodexProtocolGuard({
      scheduler,
      transport,
      context: () => effectContext(identity),
      onError: (origin) => lifecycle.protocolError(origin),
      diagnostic: () => {},
    }),
    matchesAuthorizedAnswer: () => Promise.resolve(control.answersCurrent),
  });
  const live = session;
  const receive = (frame: unknown, origin = source()) => live.receive(JSON.stringify(frame), origin);
  if (initialize) {
    const initializing = transport.initialize(
      { clientInfo: { name: "talktalk", version: "0.0.0" }, capabilities: { experimentalApi: true } },
      effectContext(identity),
    );
    await receive({ id: 0, result: {} });
    if (!(await initializing).ok) throw new Error("fixture_initialize_failed");
  }
  const waitWrites = (count: number) =>
    write.attempts.length >= count ? Promise.resolve() : new Promise<void>((resolve) => waiting.set(count, resolve));
  return {
    session: live,
    identity,
    store,
    scheduler,
    write,
    events,
    order,
    control,
    source,
    receive,
    waitWrites,
    lifecycle,
    transport,
    rpc,
    isolation,
    book: book.value,
    recovery,
    resolution,
    setOffset: (value: number) => {
      offset = value;
    },
  };
}
export async function startRecovery(h: Awaited<ReturnType<typeof recoveryFixture>>) {
  const started = h.lifecycle.start(effectContext(h.identity));
  await h.waitWrites(3);
  await h.receive({ id: "lifecycle:0", result: recoveryThread });
  if (!(await started).ok) throw new Error("fixture_thread_failed");
}
export async function activeRecovery(
  h: Awaited<ReturnType<typeof recoveryFixture>>,
  pendingRequest = false,
  requestId = 0,
) {
  await startRecovery(h);
  const ctx = effectContext(h.identity);
  await h.session.send({ text: "work" }, ctx);
  await h.receive({ id: "lifecycle:1", result: { turn: { id: "turn", status: "inProgress" } } });
  await h.receive({
    method: "turn/started",
    params: { threadId: "thread", turn: { id: "turn", status: "inProgress" } },
  });
  if (pendingRequest) {
    await h.receive({
      method: "item/started",
      params: {
        threadId: "thread",
        turnId: "turn",
        item: { id: "item", type: "commandExecution", command: "echo ok", cwd: "/lane" },
      },
    });
    await h.receive({
      id: requestId,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thread", turnId: "turn", itemId: "item", command: "echo ok", cwd: "/lane" },
    });
  }
  return ctx;
}
export const terminalTurn = {
  method: "turn/completed",
  params: { threadId: "thread", turn: { id: "turn", status: "interrupted" } },
};
export const clearedRequest = { method: "serverRequest/resolved", params: { threadId: "thread", requestId: 0 } };
export const approvalContext = (identity: SessionIdentity, requestKey: EffectContext["preconditions"]["requestKey"]) =>
  effectContext(identity, {
    preconditions: {
      controlVersion: 1,
      mandateVersion: 1,
      attemptGeneration: identity.generation,
      ...(requestKey === undefined ? {} : { requestKey }),
      approvalState: "sending",
    },
  });

export async function finishCancel(h: Awaited<ReturnType<typeof recoveryFixture>>, cleanError = false) {
  await h.waitWrites(5);
  await h.receive({ id: "lifecycle:2", result: {} });
  await h.receive(terminalTurn);
  await h.waitWrites(6);
  await h.receive(
    cleanError
      ? { id: "lifecycle:3", error: { code: -32603, message: "synthetic-secret" } }
      : { id: "lifecycle:3", result: {} },
  );
}
