import { expect, test } from "bun:test";

import { testIdentity, VirtualScheduler, virtualClock } from "../../../../../packages/testkit/src/agents/ports.ts";
import { requestKeyOf, type AgentEvent, type SessionIdentity, type SourceRef } from "../contract.ts";
import type { Envelope } from "./envelope.ts";
import type { FileUpdateChange } from "./generated/v2/FileUpdateChange.ts";
import type { RequestSnapshot, RequestStore } from "./request-state.ts";
import { CodexRequests } from "./requests.ts";

class MemoryStore implements RequestStore {
  saved: RequestSnapshot | undefined;
  readonly events: AgentEvent[] = [];
  commits = 0;
  fail: "no" | "before" | "after" | "conflict" = "no";
  hold: Promise<void> | undefined;
  load(): Promise<RequestSnapshot | undefined> {
    return Promise.resolve(structuredClone(this.saved));
  }
  async commit(expected: number, next: RequestSnapshot, events: readonly AgentEvent[]): Promise<boolean> {
    this.commits += 1;
    await this.hold;
    if (this.fail === "before") throw new Error("synthetic-secret");
    if (this.fail === "conflict" || expected !== (this.saved?.revision ?? 0)) return false;
    this.saved = structuredClone(next);
    this.events.push(...structuredClone(events));
    if (this.fail === "after") throw new Error("synthetic-secret");
    return true;
  }
}
async function open(store = new MemoryStore(), identity = testIdentity()) {
  const events: AgentEvent[] = [];
  const options = {
    store,
    identity,
    clock: virtualClock(new VirtualScheduler()),
    redact: (text: string) => text.replaceAll("synthetic-secret", "[redacted]"),
    onEvent: (event: AgentEvent) => {
      events.push(event);
    },
  };
  const result = await CodexRequests.open(options);
  if (!result.ok) throw new Error("fixture_open_failed");
  const source = (offset: number): SourceRef => ({
    kind: "journal",
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    journalOffset: offset,
  });
  return { book: result.value, store, identity, events, source, options };
}
function request(
  id: string | number,
  params: Record<string, unknown> = {},
  method = "item/commandExecution/requestApproval",
): Envelope {
  return {
    kind: "request",
    id,
    method,
    params: { threadId: "thread-1", turnId: "turn-1", itemId: "item-1", ...params },
  };
}
const item: Envelope = {
  kind: "notification",
  method: "item/started",
  params: {
    threadId: "thread-1",
    turnId: "turn-1",
    item: { type: "commandExecution", id: "item-1", command: "echo ok", cwd: "/lane" },
  },
};
function key(identity: SessionIdentity, rpcId: string | number) {
  const result = requestKeyOf({ laneId: identity.laneId, connEpoch: identity.connEpoch, rpcId });
  if (!result.ok) throw new Error("fixture_key_invalid");
  return result.value;
}

test("INV-APPROVAL-001: item-before-request commits context without creating an item approval", async () => {
  const h = await open();
  expect((await h.book.consume(item, h.source(1))).ok).toBe(true);
  expect(h.store.events).toEqual([]);
  await h.book.consume(request(0, { approvalId: "detail-only" }), h.source(2));
  expect(h.store.events).toHaveLength(1);
  expect(h.events[0]).toMatchObject({
    type: "request.opened",
    requestKey: key(h.identity, 0),
    request: { rpcId: 0 },
    action: { kind: "exec", summary: "echo ok" },
    itemId: "item-1",
  });
  expect(h.book.lookup(key(h.identity, 0))).toMatchObject({
    requestVersion: 1,
    approvalId: "detail-only",
    state: "open",
    context: { item: { command: "echo ok", cwd: "/lane" }, request: {}, problems: [], redacted: false },
  });
});

test("INV-ADAPTER-005: typed request IDs and multiple requests per item stay independent", async () => {
  const h = await open();
  await h.book.consume(item, h.source(1));
  for (const [index, id] of [0, "0", 7].entries()) await h.book.consume(request(id), h.source(index + 2));
  expect(h.book.snapshot().requests.map((entry) => entry.request.rpcId)).toEqual([0, "0", 7]);
  expect(new Set(h.book.snapshot().requests.map((entry) => entry.requestKey)).size).toBe(3);
  expect(h.store.events).toHaveLength(3);
});

test("missing item falls back only to request fields and explicitly marks incomplete context", async () => {
  const h = await open();
  await h.book.consume(request(1, { command: "echo fallback", cwd: "/lane" }), h.source(1));
  expect(h.book.lookup(key(h.identity, 1))?.context).toEqual({
    request: { command: "echo fallback", cwd: "/lane" },
    problems: ["item_missing"],
    redacted: false,
  });
  await h.book.consume(request(2, { itemId: undefined }), h.source(2));
  const missing = h.book.lookup(key(h.identity, 2));
  expect(missing?.itemId).toBeUndefined();
  expect(missing?.context.request).toEqual({});
  expect(missing?.context.problems).toEqual(["item_missing", "command_missing", "cwd_missing"]);
});

test("conflicting item and request context remains separate for owner review", async () => {
  const h = await open();
  await h.book.consume(item, h.source(1));
  await h.book.consume(request(1, { command: "rm other", cwd: "/other" }), h.source(2));
  expect(h.book.lookup(key(h.identity, 1))?.context).toMatchObject({
    item: { command: "echo ok", cwd: "/lane" },
    request: { command: "rm other", cwd: "/other" },
    problems: ["command_conflict", "cwd_conflict"],
  });
});

test("file approval preserves observed changes and requested grantRoot", async () => {
  const h = await open();
  const changes: FileUpdateChange[] = [{ path: "/lane/a", kind: { type: "update", move_path: null }, diff: "+ok" }];
  await h.book.consume(
    {
      kind: "notification",
      method: "item/started",
      params: { threadId: "thread-1", turnId: "turn-1", item: { id: "item-1", type: "fileChange", changes } },
    },
    h.source(1),
  );
  await h.book.consume(request(4, { grantRoot: "/lane" }, "item/fileChange/requestApproval"), h.source(2));
  expect(h.book.lookup(key(h.identity, 4))?.context).toEqual({
    request: { grantRoot: "/lane" },
    item: { changes },
    problems: [],
    redacted: false,
  });
  expect(h.events[0]).toMatchObject({ action: { kind: "write" } });
});

test("INV-APPROVAL-002: committed mapping reconstructs after restart and replay creates no duplicate", async () => {
  const h = await open();
  await h.book.consume(item, h.source(1));
  await h.book.consume(request(1), h.source(2));
  const restored = await open(h.store, h.identity);
  expect(restored.book.lookup(key(h.identity, 1))).toEqual(h.book.lookup(key(h.identity, 1)));
  expect(await restored.book.consume(request(1), h.source(2))).toEqual({ ok: true, value: [] });
  expect(h.store.commits).toBe(2);
  expect(h.store.events).toHaveLength(1);
  expect(restored.events).toEqual([]);
});

test("a duplicate request at another journal offset is not another logical approval", async () => {
  const h = await open();
  await h.book.consume(request(1), h.source(1));
  await h.book.consume(request(1), h.source(2));
  expect(h.book.snapshot().journalOffset).toBe(2);
  expect(h.store.events).toHaveLength(1);
  expect(h.book.snapshot().requests).toHaveLength(1);
});

test("reused request ID with different identity blocks without overwriting its mapping", async () => {
  const h = await open();
  await h.book.consume(request(1), h.source(1));
  expect((await h.book.consume(request(1, { turnId: "wrong-turn" }), h.source(2))).ok).toBe(false);
  expect(h.book.lookup(key(h.identity, 1))?.turnId).toBe("turn-1");
  expect((await h.book.consume(request(2), h.source(3))).ok).toBe(false);
  expect(h.store.events).toHaveLength(1);
});

test("no event or answerable mapping is exposed before persistence accepts the transaction", async () => {
  const h = await open();
  const held = Promise.withResolvers<void>();
  h.store.hold = held.promise;
  const committed = h.book.consume(request(1), h.source(1));
  expect(h.book.lookup(key(h.identity, 1))).toBeUndefined();
  expect(h.events).toEqual([]);
  held.resolve();
  expect((await committed).ok).toBe(true);
  expect(h.events).toEqual(h.store.events);
});

test.each(["before", "conflict"] as const)(
  "store %s failure publishes no approval and never retries",
  async (failure) => {
    const h = await open();
    h.store.fail = failure;
    const result = await h.book.consume(request(1), h.source(1));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("synthetic-secret");
    expect(h.events).toEqual([]);
    expect(h.book.lookup(key(h.identity, 1))).toBeUndefined();
    await h.book.consume(request(1), h.source(1));
    expect(h.store.commits).toBe(1);
  },
);

test("lost commit acknowledgement reconstructs the committed event without publishing it twice", async () => {
  const h = await open();
  h.store.fail = "after";
  expect((await h.book.consume(request(1), h.source(1))).ok).toBe(false);
  expect(h.events).toEqual([]);
  expect(h.store.events).toHaveLength(1);
  h.store.fail = "no";
  const restored = await open(h.store, h.identity);
  await restored.book.consume(request(1), h.source(1));
  expect(restored.book.lookup(key(h.identity, 1))).toBeDefined();
  expect(h.store.events).toHaveLength(1);
});

test("concurrent journal deliveries commit in invocation order", async () => {
  const h = await open();
  const first = h.book.consume(item, h.source(1));
  const second = h.book.consume(request(1), h.source(2));
  expect((await first).ok).toBe(true);
  expect((await second).ok).toBe(true);
  expect(h.book.lookup(key(h.identity, 1))?.context.problems).toEqual([]);
  expect(h.store.saved?.revision).toBe(2);
});

test("new epochs and superseded attempts cannot load or consume old request origins", async () => {
  const h = await open();
  await h.book.consume(request(1), h.source(1));
  for (const identity of [
    { ...h.identity, connEpoch: 2 },
    { ...h.identity, generation: 2 },
  ])
    expect((await CodexRequests.open({ ...h.options, identity })).ok).toBe(false);
  expect((await h.book.consume(request(2), { ...h.source(2), connEpoch: 2 })).ok).toBe(false);
  expect(h.store.commits).toBe(1);
});

test("historical observations never reopen requests or fabricate item context", async () => {
  const h = await open();
  await h.book.consume(request(1, { historical: true }), h.source(1));
  await h.book.consume({ kind: "notification", method: "item/started", params: { historical: true } }, h.source(2));
  expect(h.book.snapshot()).toMatchObject({ requests: [], items: [] });
  expect(h.store.events).toEqual([]);
});

test("secrets are redacted before persistence and raw inherited metadata is omitted", async () => {
  const h = await open();
  await h.book.consume(
    request(1, { command: "echo synthetic-secret", reason: "synthetic-secret", env: { TOKEN: "synthetic-secret" } }),
    h.source(1),
  );
  expect(JSON.stringify(h.store.saved)).not.toContain("synthetic-secret");
  expect(JSON.stringify(h.store.events)).not.toContain("synthetic-secret");
  expect(h.book.lookup(key(h.identity, 1))?.context).toMatchObject({
    redacted: true,
    request: { command: "echo [redacted]", reason: "[redacted]" },
  });
});

test("network requests retain destination with unknown port and invalid decisions fail closed", async () => {
  const h = await open();
  await h.book.consume(
    request(1, {
      networkApprovalContext: { host: "example.invalid", protocol: "https" },
      availableDecisions: ["accept", "unexpected"],
    }),
    h.source(1),
  );
  const entry = h.book.lookup(key(h.identity, 1));
  expect(entry).toMatchObject({
    network: true,
    decisionsValid: false,
    availableDecisions: [],
    context: { request: { network: { host: "example.invalid", protocol: "https" } } },
  });
  expect(h.events[0]).toMatchObject({ action: { kind: "network" } });
});

test("unsafe numeric request IDs and missing routing identity cannot create mappings", async () => {
  for (const frame of [request(Number.MAX_SAFE_INTEGER + 1), request(1, { threadId: undefined })]) {
    const h = await open();
    expect((await h.book.consume(frame, h.source(1))).ok).toBe(false);
    expect(h.store.saved).toBeUndefined();
  }
});

test("empty action fields remain explicitly incomplete", async () => {
  const h = await open();
  await h.book.consume(request(1, { command: "", cwd: " " }), h.source(1));
  expect(h.book.lookup(key(h.identity, 1))?.context.problems).toEqual([
    "item_missing",
    "command_missing",
    "cwd_missing",
  ]);
});

test("two core readers cannot overwrite a newer committed mapping", async () => {
  const first = await open();
  const stale = await open(first.store, first.identity);
  await first.book.consume(request(1), first.source(1));
  expect((await stale.book.consume(request(2), first.source(2))).ok).toBe(false);
  expect(first.store.saved?.requests.map((entry) => entry.request.rpcId)).toEqual([1]);
  expect(stale.events).toEqual([]);
});
