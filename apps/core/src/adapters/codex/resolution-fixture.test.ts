import {
  effectContext,
  testIdentity,
  VirtualScheduler,
  virtualClock,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import { type AgentDecision, type AgentEvent, type SourceRef } from "../contract.ts";
import type { RequestSnapshot, RequestStore } from "./request-state.ts";
import type { HostWriteEvidence } from "./request-state.ts";
import { CodexRequests } from "./requests.ts";
import { CodexResolution, type ResponseReceipt } from "./resolution.ts";

class MemoryStore implements RequestStore {
  saved: RequestSnapshot | undefined;
  events: AgentEvent[] = [];
  failAt = -1;
  lostAckAt = -1;
  load() {
    return Promise.resolve(structuredClone(this.saved));
  }
  commit(expected: number, next: RequestSnapshot, events: readonly AgentEvent[]) {
    if (next.revision === this.failAt) throw new Error("synthetic-secret");
    if (expected !== (this.saved?.revision ?? 0)) return Promise.resolve(false);
    this.saved = structuredClone(next);
    this.events.push(...structuredClone(events));
    if (next.revision === this.lostAckAt) throw new Error("synthetic-secret");
    return Promise.resolve(true);
  }
}
export async function fixture() {
  const identity = testIdentity(),
    store = new MemoryStore();
  const result = await CodexRequests.open({
    identity,
    store,
    clock: virtualClock(new VirtualScheduler()),
    redact: (text) => text,
    onEvent: () => {},
  });
  if (!result.ok) throw new Error("fixture_failed");
  const source = (journalOffset: number): SourceRef => ({
    kind: "journal",
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    journalOffset,
  });
  const book = result.value;
  await book.consume(
    {
      kind: "request",
      id: 0,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thread", turnId: "turn", itemId: "item", command: "echo ok", cwd: "/lane" },
    },
    source(1),
  );
  const resolve = (offset = 3, requestId: string | number = 0, threadId = "thread") =>
    book.consume(
      { kind: "notification", method: "serverRequest/resolved", params: { threadId, requestId } },
      source(offset),
    );
  const entry = book.snapshot().requests[0];
  if (entry === undefined) throw new Error("fixture_missing");
  const key = entry.requestKey;
  const ctx = effectContext(identity, {
    preconditions: {
      controlVersion: 1,
      mandateVersion: 1,
      attemptGeneration: 1,
      requestKey: key,
      approvalState: "sending",
    },
  });
  const control = {
    current: true,
    final: true,
    writes: 0,
    attempts: 0,
    throwWrite: false,
    check: undefined as Promise<boolean> | undefined,
    receipt: undefined as Promise<ResponseReceipt> | undefined,
    proof: undefined as ((proof: HostWriteEvidence) => HostWriteEvidence) | undefined,
  };
  const entered = Promise.withResolvers<void>();
  const ports = {
    current: () => control.check ?? Promise.resolve(control.current),
    write: (sending: typeof entry, writing: typeof ctx) => {
      control.attempts += 1;
      entered.resolve();
      if (control.throwWrite) throw new Error("synthetic-secret");
      if (!control.final) return Promise.resolve({ written: false } as const);
      control.writes += 1;
      const proof: HostWriteEvidence = {
        requestKey: key,
        outboxId: writing.outboxId,
        claimEpoch: writing.claimEpoch,
        requestVersion: sending.requestVersion,
        source: source(2),
      };
      return control.receipt ?? Promise.resolve({ written: true, evidence: control.proof?.(proof) ?? proof } as const);
    },
  };
  const resolution = new CodexResolution(book, identity, ports);
  const queue = (decision: AgentDecision = "accept") => resolution.queue(key, 1, decision, ctx);
  const send = () => resolution.send(key, 2);
  return { identity, store, book, source, resolve, key, ctx, control, entered, ports, resolution, queue, send };
}
