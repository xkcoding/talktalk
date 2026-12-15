import type { RpcId, Scheduler } from "@talktalk/protocol";

import {
  refuse,
  type AgentEvent,
  type Capabilities,
  type EffectContext,
  type OpResult,
  type StartRequest,
} from "../contract.ts";
import type { Redact } from "./content-events.ts";
import { decisionPorts, type DecisionPorts } from "./decisions.ts";
import { initializeReadiness, readinessValid, type DriverReadiness } from "./driver-readiness.ts";
import { IsolationGate } from "./isolation-gate.ts";
import { JournalRpc } from "./journal-rpc.ts";
import { CodexLifecycle } from "./lifecycle.ts";
import type { CodexPolicy } from "./policy.ts";
import { CodexProtocolGuard } from "./protocol-guard.ts";
import { CodexRecovery } from "./recovery.ts";
import type { HostWriteEvidence, RequestEntry, RequestStore } from "./request-state.ts";
import { CodexRequests } from "./requests.ts";
import { CodexResolution } from "./resolution.ts";
import { CodexSession } from "./session.ts";
import { CodexTransport, initializeParams } from "./transport.ts";
import { serverVersion } from "./version.ts";

export interface RuntimeOptions {
  readonly request: StartRequest;
  readonly policy: CodexPolicy;
  readonly readiness: DriverReadiness;
  readonly capabilities: Capabilities;
  readonly scheduler: Scheduler;
  readonly store: RequestStore;
  readonly redact: Redact;
  readonly decisions: Pick<DecisionPorts, "current" | "authorize" | "destination">;
  /** Retrieve C7's durable write record; the write port records it before exposing resolved frames. */
  readonly evidence: (entry: RequestEntry, ctx: EffectContext) => Promise<HostWriteEvidence>;
  readonly effect: (id?: RpcId) => EffectContext;
  readonly matchesAuthorizedAnswer: ConstructorParameters<typeof CodexSession>[0]["matchesAuthorizedAnswer"];
  readonly supersedeQueued: ConstructorParameters<typeof CodexRecovery>[0]["supersedeQueued"];
  readonly stop: () => void;
}

export function responseWriter(
  transport: CodexTransport,
  evidence: RuntimeOptions["evidence"],
): DecisionPorts["write"] {
  return async (entry, ctx, result) => {
    const written = await transport.respond(entry.request.rpcId, result, ctx);
    if (!written.ok) {
      if (written.refusal.code === "transport_lost") throw new Error("response_outcome_unknown");
      return { written: false };
    }
    return { written: true, evidence: await evidence(entry, ctx) };
  };
}

/** The only production composition; contract harnesses use these same components and host fences. */
export async function createCodexRuntime(options: RuntimeOptions) {
  if (!readinessValid(options.readiness, options.request.identity, options.policy))
    return refuse("not_ready", "driver_readiness_required");
  const { request, effect } = options,
    { identity, ports } = request;
  let recovery: CodexRecovery | undefined, session: CodexSession | undefined;
  const publish = (event: AgentEvent) => {
    recovery?.observe(event);
    request.onEvent(event);
  };
  const opened = await CodexRequests.open({
    identity,
    clock: ports.clock,
    store: options.store,
    redact: options.redact,
    onEvent: publish,
  });
  if (!opened.ok) return opened;
  const requests = opened.value;
  const transport = new CodexTransport({
    identity,
    write: ports.write,
    scheduler: options.scheduler,
    onRequest: () => {},
    onNotification: () => {},
    onError: () => {
      session?.transportError();
    },
  });
  const rpc = new JournalRpc(transport, identity, (frame, source) => session?.observe(frame, source));
  const isolation = new IsolationGate(
    {
      scheduler: options.scheduler,
      rpc: {
        request: async (method, params) => {
          const result = await rpc.submit(method, params, effect()).response;
          return result.ok ? { ok: true, value: result.value.value } : result;
        },
      },
      decline: (id, result) => transport.respond(id, result, effect(id)),
      stop: options.stop,
    },
    options.policy.cwd,
    options.policy,
  );
  const lifecycle = new CodexLifecycle({
    identity,
    clock: ports.clock,
    policy: options.policy,
    rpc,
    isolation,
    readiness: options.readiness,
    capabilities: options.capabilities,
    redact: options.redact,
    onEvent: publish,
  });
  recovery = new CodexRecovery({
    identity,
    scheduler: options.scheduler,
    stepTimeoutMs: 1000,
    rpc,
    lifecycle,
    lane: ports.laneControl,
    supersedeQueued: options.supersedeQueued,
  });
  const resolution = new CodexResolution(
    requests,
    identity,
    decisionPorts({
      ...options.decisions,
      write: responseWriter(transport, options.evidence),
    }),
  );
  const protocol = new CodexProtocolGuard({
    scheduler: options.scheduler,
    transport,
    context: (frame) => effect(frame.id),
    onError: (source) => lifecycle.protocolError(source),
    diagnostic: () => {},
  });
  session = new CodexSession({
    identity,
    lifecycle,
    requests,
    resolution,
    recovery,
    rpc,
    transport,
    protocol,
    stop: options.stop,
    matchesAuthorizedAnswer: options.matchesAuthorizedAnswer,
  });
  const live = session;
  return {
    ok: true as const,
    value: {
      session: live,
      settingsChecks: isolation.settingsChecks.bind(isolation),
      requests,
      resolution,
      recovery,
      lifecycle,
      transport,
      initialize: async (expectedVersion: string): Promise<OpResult<true>> => {
        const initialized = await transport.initialize(initializeParams(), effect());
        if (
          !initialized.ok ||
          !initializeReadiness(options.readiness, serverVersion(initialized.value)).ok ||
          expectedVersion !== options.readiness.detectedVersion ||
          options.readiness.status !== "ready"
        ) {
          await live.close();
          return refuse("not_ready", "initialize_version_not_approved");
        }
        return { ok: true, value: true };
      },
    },
  };
}
export type CodexRuntime = Extract<Awaited<ReturnType<typeof createCodexRuntime>>, { ok: true }>["value"];
