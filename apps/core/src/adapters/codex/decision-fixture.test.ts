import {
  effectContext,
  testIdentity,
  VirtualScheduler,
  virtualClock,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import type { AgentEvent } from "../contract.ts";
import { decisionPorts, type DecisionAuthorization, type DecisionResponse } from "./decisions.ts";
import type { ApprovalMethod, RequestEntry, RequestSnapshot, ResponseIntent } from "./request-state.ts";
import { CodexRequests } from "./requests.ts";
import { CodexResolution } from "./resolution.ts";

/** Pure deterministic fixture for policy and persistence boundary tests. */
export async function decisionFixture(
  method: ApprovalMethod = "item/commandExecution/requestApproval",
  params: Record<string, unknown> = {},
) {
  const identity = testIdentity();
  let saved: RequestSnapshot | undefined;
  const events: AgentEvent[] = [];
  const source = (journalOffset: number) => ({
    kind: "journal" as const,
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    journalOffset,
  });
  const store = {
    load: () => Promise.resolve(structuredClone(saved)),
    commit: (revision: number, next: RequestSnapshot, normalized: readonly AgentEvent[]) => {
      if (revision !== (saved?.revision ?? 0)) return Promise.resolve(false);
      saved = structuredClone(next);
      events.push(...structuredClone(normalized));
      return Promise.resolve(true);
    },
  };
  const opened = await CodexRequests.open({
    identity,
    store,
    clock: virtualClock(new VirtualScheduler()),
    redact: (text) => text.replaceAll("synthetic-secret", "[redacted]"),
    onEvent: () => {},
  });
  if (!opened.ok) throw new Error("fixture_open_failed");
  const book = opened.value;
  await book.consume(
    {
      kind: "notification",
      method: "item/started",
      params: {
        threadId: "thread",
        turnId: "turn",
        item: { type: "commandExecution", id: "item", command: "echo ok", cwd: "/lane" },
      },
    },
    source(1),
  );
  const observed = await book.consume(
    {
      kind: "request",
      id: 0,
      method,
      params: { threadId: "thread", turnId: "turn", itemId: "item", command: "echo ok", cwd: "/lane", ...params },
    },
    source(2),
  );
  const entry = book.snapshot().requests[0];
  const key = entry?.requestKey;
  const ctx = effectContext(identity, {
    preconditions: {
      controlVersion: 1,
      mandateVersion: 1,
      attemptGeneration: 1,
      ...(key === undefined ? {} : { requestKey: key }),
      ...(method === "item/tool/requestUserInput" ? { questionState: "sending" } : { approvalState: "sending" }),
    },
  });
  const frames: { id: string | number; result: DecisionResponse }[] = [];
  const send = async (authorization: DecisionAuthorization, intent: ResponseIntent = "accept") => {
    if (entry === undefined) throw new Error("fixture_entry_missing");
    const resolution = new CodexResolution(
      book,
      identity,
      decisionPorts({
        current: () => Promise.resolve(true),
        authorize: () => Promise.resolve({ ok: true, value: authorization }),
        write: (sending, context, result) => {
          frames.push({ id: sending.request.rpcId, result });
          return Promise.resolve({
            written: true,
            evidence: {
              requestKey: sending.requestKey,
              outboxId: context.outboxId,
              claimEpoch: context.claimEpoch,
              requestVersion: sending.requestVersion,
              source: source(3),
            },
          });
        },
      }),
    );
    const queued = await resolution.queue(entry.requestKey, entry.requestVersion, intent, ctx);
    return queued.ok ? resolution.send(entry.requestKey, queued.value.requestVersion) : queued;
  };
  const sending = (intent: ResponseIntent = "accept"): RequestEntry => {
    if (entry === undefined) throw new Error("fixture_entry_missing");
    return { ...entry, state: "sending", effect: ctx, authorizedDecision: intent };
  };
  return { identity, store, events, book, source, observed, entry, ctx, frames, send, sending, saved: () => saved };
}
