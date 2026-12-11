import { expect, test } from "bun:test";

import {
  effectContext,
  testIdentity,
  VirtualScheduler,
  virtualClock,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import { requestKeyOf, type AgentDecision, type AgentEvent, type SourceRef } from "../contract.ts";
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
async function fixture() {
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
test("resolved without a write clears the typed request without claiming execution", async () => {
  const h = await fixture();
  await h.resolve();
  expect(h.store.events.at(-1)).toMatchObject({ type: "request.resolved", resolution: "cleared" });
  expect(h.book.snapshot().requests[0]?.state).toBe("cleared");
  expect(h.store.events.filter((event) => event.type === "item.completed")).toEqual([]);
});

test.each(["accept", "decline"] as const)(
  "positive durable %s write then resolved acknowledges delivery only",
  async (decision) => {
    const h = await fixture();
    expect((await h.queue(decision)).ok).toBe(true);
    expect(h.book.lookup(h.key)?.state).toBe("queued");
    expect(await h.send()).toEqual({ ok: true, value: { delivery: "accepted_locally", outboxId: h.ctx.outboxId } });
    expect(h.book.lookup(h.key)?.state).toBe("written");
    expect(h.store.events.filter((e) => e.type === "request.resolved")).toEqual([]);
    await h.resolve();
    expect(h.store.events.at(-1)).toMatchObject({
      type: "request.resolved",
      resolution: "answered",
      delivery: { outboxId: h.ctx.outboxId, claimEpoch: 1 },
    });
    expect(h.book.lookup(h.key)).toMatchObject({ state: "answered", authorizedDecision: decision });
  },
);

test("a queued answer cleared before dispatch emits zero response bytes", async () => {
  const h = await fixture();
  await h.queue();
  await h.resolve();
  expect((await h.send()).ok).toBe(false);
  expect(h.control.writes).toBe(0);
  expect(h.book.lookup(h.key)?.state).toBe("cleared");
});

test("clear racing an asynchronous current-state check invalidates its version fence", async () => {
  const h = await fixture(),
    check = Promise.withResolvers<boolean>();
  await h.queue();
  h.control.check = check.promise;
  const pending = h.send();
  await h.resolve();
  check.resolve(true);
  expect((await pending).ok).toBe(false);
  expect(h.control.attempts).toBe(0);
});

test("a stale current gate never attempts the host write", async () => {
  const h = await fixture();
  await h.queue();
  h.control.current = false;
  expect((await h.send()).ok).toBe(false);
  expect(h.control.attempts).toBe(0);
});

test("the final host fence refuses a claim revoked after the preflight", async () => {
  const h = await fixture();
  await h.queue();
  h.control.final = false;
  expect((await h.send()).ok).toBe(false);
  expect(h.book.lookup(h.key)?.state).toBe("open");
  await h.resolve();
  expect(h.book.lookup(h.key)?.state).toBe("cleared");
  expect(h.control.writes).toBe(0);
});

test("write uncertainty plus resolved stays ambiguous with no resend", async () => {
  const h = await fixture();
  await h.queue();
  h.control.throwWrite = true;
  const result = await h.send();
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain("synthetic-secret");
  await h.resolve();
  expect(h.store.events.at(-1)).toMatchObject({ type: "request.resolved", resolution: "ambiguous" });
  expect(h.store.events.at(-1)).not.toHaveProperty("delivery");
  expect((await h.send()).ok).toBe(false);
  expect(h.control.attempts).toBe(1);
});

test("resolved while a write is in flight cannot become answered from a late receipt", async () => {
  const h = await fixture(),
    receipt = Promise.withResolvers<ResponseReceipt>();
  await h.queue();
  h.control.receipt = receipt.promise;
  const pending = h.send();
  await h.entered.promise;
  await h.resolve();
  receipt.resolve({
    written: true,
    evidence: { requestKey: h.key, outboxId: h.ctx.outboxId, claimEpoch: 1, requestVersion: 3, source: h.source(2) },
  });
  expect((await pending).ok).toBe(true);
  expect(h.book.lookup(h.key)?.state).toBe("ambiguous");
  expect(h.store.events.filter((e) => e.type === "request.resolved")).toHaveLength(1);
});

test("a duplicate resolution is idempotent across offsets and cannot change its result", async () => {
  const h = await fixture();
  await h.resolve();
  await h.resolve(3);
  await h.resolve(4);
  expect(h.store.events.filter((e) => e.type === "request.resolved")).toHaveLength(1);
});

test("resolution uses thread and typed RPC identity rather than item or approval identity", async () => {
  const h = await fixture();
  await h.resolve(2, "0");
  expect(h.book.lookup(h.key)?.state).toBe("open");
  expect((await h.resolve(3, 0, "wrong-thread")).ok).toBe(false);
  expect(h.book.lookup(h.key)?.state).toBe("open");
});

test.each(["completed", "failed", "declined", "interrupted", "unexpected"])(
  "item %s is separate from decision delivery",
  async (status) => {
    const h = await fixture();
    await h.queue("decline");
    await h.send();
    await h.resolve();
    await h.book.consume(
      {
        kind: "notification",
        method: "item/completed",
        params: { threadId: "thread", turnId: "turn", item: { id: "item", type: "commandExecution", status } },
      },
      h.source(4),
    );
    expect(h.book.lookup(h.key)).toMatchObject({
      state: "answered",
      authorizedDecision: "decline",
      itemStatus: status === "unexpected" ? "unknown" : status,
    });
    expect(h.store.events.filter((e) => e.type === "request.resolved")).toHaveLength(1);
  },
);

test("item completion without a response never implies the owner accepted", async () => {
  const h = await fixture();
  await h.book.consume(
    {
      kind: "notification",
      method: "item/completed",
      params: {
        threadId: "thread",
        turnId: "turn",
        item: { id: "item", type: "commandExecution", status: "completed" },
      },
    },
    h.source(2),
  );
  expect(h.book.lookup(h.key)?.state).toBe("open");
  await h.resolve();
  expect(h.book.lookup(h.key)).toMatchObject({ state: "cleared", itemStatus: "completed" });
  expect(h.book.lookup(h.key)?.authorizedDecision).toBeUndefined();
});

test.each(["epoch", "generation", "request", "state"])("stale %s precondition refuses queueing", async (kind) => {
  const h = await fixture();
  const other = requestKeyOf({ ...h.identity, rpcId: "0" });
  if (!other.ok) throw new Error("fixture_key_failed");
  const ctx = {
    ...h.ctx,
    ...(kind === "epoch" ? { connEpoch: 2 } : {}),
    preconditions: {
      ...h.ctx.preconditions,
      ...(kind === "generation" ? { attemptGeneration: 2 } : {}),
      ...(kind === "request" ? { requestKey: other.value } : {}),
      ...(kind === "state" ? { approvalState: "superseded" as const } : {}),
    },
  };
  expect((await h.resolution.queue(h.key, 1, "accept", ctx)).ok).toBe(false);
  expect(h.control.writes).toBe(0);
});

test.each(["epoch", "effect", "claim", "version", "order"])(
  "mismatched host evidence (%s) remains uncertain",
  async (kind) => {
    const h = await fixture();
    await h.queue();
    h.control.proof = (proof) => ({
      ...proof,
      ...(kind === "effect" ? { outboxId: effectContext(h.identity).outboxId } : {}),
      ...(kind === "claim" ? { claimEpoch: 2 } : {}),
      ...(kind === "version" ? { requestVersion: 99 } : {}),
      source: kind === "epoch" ? { ...h.source(2), connEpoch: 2 } : kind === "order" ? h.source(1) : proof.source,
    });
    expect((await h.send()).ok).toBe(false);
    await h.resolve();
    expect(h.book.lookup(h.key)?.state).toBe("ambiguous");
  },
);

test("write evidence ordered after resolution never proves answered", async () => {
  const h = await fixture();
  await h.queue();
  h.control.proof = (proof) => ({ ...proof, source: h.source(4) });
  await h.send();
  await h.resolve(3);
  expect(h.book.lookup(h.key)?.state).toBe("ambiguous");
});

test("persistence failure before sending produces zero host attempts", async () => {
  const h = await fixture();
  await h.queue();
  h.store.failAt = 3;
  expect((await h.send()).ok).toBe(false);
  expect(h.control.attempts).toBe(0);
});

test("lost durable-write commit acknowledgement is restored without retry", async () => {
  const h = await fixture();
  await h.queue();
  h.store.lostAckAt = 4;
  expect((await h.send()).ok).toBe(false);
  const opened = await CodexRequests.open({
    identity: h.identity,
    store: h.store,
    clock: virtualClock(new VirtualScheduler()),
    redact: (text) => text,
    onEvent: () => {},
  });
  if (!opened.ok) throw new Error("fixture_restore_failed");
  expect(opened.value.lookup(h.key)?.state).toBe("written");
  const resolution = new CodexResolution(opened.value, h.identity, h.ports);
  expect((await resolution.send(h.key, 4)).ok).toBe(false);
  await opened.value.consume(
    { kind: "notification", method: "serverRequest/resolved", params: { threadId: "thread", requestId: 0 } },
    h.source(3),
  );
  expect(opened.value.lookup(h.key)?.state).toBe("answered");
  expect(h.control.writes).toBe(1);
});

test("concurrent dispatch and reused effects cannot produce a second write", async () => {
  const h = await fixture();
  await h.queue();
  const results = await Promise.all([h.send(), h.send()]);
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(h.control.writes).toBe(1);
  expect((await h.queue()).ok).toBe(false);
});

test("restart preserves the in-flight fence and refuses stale or fabricated evidence", async () => {
  const h = await fixture();
  await h.queue();
  h.control.throwWrite = true;
  await h.send();
  const options = {
    identity: h.identity,
    store: h.store,
    clock: virtualClock(new VirtualScheduler()),
    redact: (text: string) => text,
    onEvent: () => {},
  };
  const restored = await CodexRequests.open(options);
  if (!restored.ok) throw new Error("fixture_restore_failed");
  expect(restored.value.lookup(h.key)?.state).toBe("sending");
  expect((await new CodexResolution(restored.value, h.identity, h.ports).send(h.key, 3)).ok).toBe(false);
  const saved = h.store.saved;
  if (saved === undefined) throw new Error("fixture_snapshot_missing");
  h.store.saved = {
    ...saved,
    requests: saved.requests.map((entry) => Object.assign({}, entry, { state: "answered" as const })),
  };
  expect((await CodexRequests.open(options)).ok).toBe(false);
  expect(h.control.attempts).toBe(1);
});

test.each(["stale", "not-written"])("refused accept (%s) leaves room for an owner decline", async (kind) => {
  const h = await fixture();
  await h.queue();
  h.control.current = kind !== "stale";
  h.control.final = kind !== "not-written";
  expect((await h.send()).ok).toBe(false);
  const open = h.book.lookup(h.key)!;
  expect(open.state).toBe("open");
  expect((await h.resolution.queue(h.key, open.requestVersion, "decline", h.ctx)).ok).toBe(false);
  const decline = effectContext(h.identity, { preconditions: h.ctx.preconditions });
  const queued = await h.resolution.queue(h.key, open.requestVersion, "decline", decline);
  expect(queued.ok).toBe(true);
  if (!queued.ok) throw new Error("decline_not_queued");
  h.control.current = true;
  h.control.final = true;
  expect((await h.resolution.send(h.key, queued.value.requestVersion)).ok).toBe(true);
  expect(h.book.lookup(h.key)?.authorizedDecision).toBe("decline");
  expect(h.control.writes).toBe(1);
});
