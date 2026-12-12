import { expect, test } from "bun:test";

import { isPlainObject } from "@talktalk/protocol";

import { effectContext, testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import { loadFixture } from "../../../../../packages/testkit/src/agents/replay.ts";
import {
  finishCancel,
  activeRecovery,
  approvalContext,
  clearedRequest,
  recoveryFixture,
  recoveryThread,
  startRecovery,
  terminalTurn,
} from "./recovery-fixture.test.ts";

test("interrupt local/RPC acceptance is distinct from terminal evidence; waiter precedes the write", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  const ctx = effectContext(h.identity);
  h.control.onWrite = (frame) => {
    if (frame["method"] === "turn/interrupt") void h.receive(terminalTurn);
  };
  expect((await h.session.interrupt(ctx)).ok).toBe(true);
  await h.session.checkpoint();
  expect(h.events.filter((event) => event.type === "turn.completed")).toHaveLength(1);
  expect((await h.session.interrupt(ctx)).ok).toBe(true);
  expect(h.write.frames().filter((frame) => isPlainObject(frame) && frame["method"] === "turn/interrupt")).toHaveLength(
    1,
  );
});

test("S4 order clears an unanswered approval after interrupted turn without inventing item completion", async () => {
  const fixture = loadFixture(`${import.meta.dir}/fixtures/codex-recovery-interrupt-0.173.0.ndjson`);
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const pending = h.recovery.cancel(effectContext(h.identity), effectContext(h.identity));
  await h.waitWrites(5);
  await h.receive({ id: "lifecycle:2", result: {} });
  expect(h.events.some((event) => event.type === "turn.completed")).toBe(false);
  expect(h.order).not.toContain("thread/backgroundTerminals/clean");
  for (const record of fixture.records) await h.receive(record.frame);
  await h.waitWrites(6);
  await h.receive({ id: "lifecycle:3", result: {} });
  const result = await pending;
  expect(result.ok).toBe(true);
  if (result.ok)
    expect(result.value).toMatchObject({ interrupt: { ok: true, value: { status: "interrupted" } }, quiescent: true });
  expect(
    h.events.filter((event) => event.type === "turn.completed" || event.type === "request.resolved"),
  ).toMatchObject(fixture.expected);
  const types = h.events.map((event) => event.type);
  expect(types.indexOf("turn.completed")).toBeLessThan(types.indexOf("request.resolved"));
  expect(types).not.toContain("item.completed");
  expect(h.book.snapshot().requests[0]?.state).toBe("cleared");
  expect(h.session.snapshot().openItems).toEqual([]);
  expect(h.book.snapshot().requests[0]?.itemStatus).toBe("interrupted");
  expect(h.control.kills).toBe(0);
  expect((await h.session.send({ text: "next" }, effectContext(h.identity))).ok).toBe(true);
});

test("cancel supersedes queued responses before interrupt and emits no approval bytes", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const entry = h.book.snapshot().requests[0];
  if (entry === undefined) throw new Error("fixture_request_missing");
  const queued = await h.resolution.queue(entry.requestKey, 1, "accept", approvalContext(h.identity, entry.requestKey));
  expect(queued.ok).toBe(true);
  const cancel = h.recovery.cancel(effectContext(h.identity), effectContext(h.identity));
  await h.waitWrites(5);
  expect((await h.resolution.send(entry.requestKey, 2)).ok).toBe(false);
  expect(h.order.indexOf("supersede-queued")).toBeLessThan(h.order.indexOf("turn/interrupt"));
  await h.receive(terminalTurn);
  await h.receive(clearedRequest);
  await h.waitWrites(6);
  await h.receive({ id: "lifecycle:3", result: {} });
  expect((await cancel).ok).toBe(true);
  expect(h.order).not.toContain("response");
});

test("running command survives interrupt and clean is followed by a host process check", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  h.control.commands = [77];
  const cancel = h.recovery.cancel(effectContext(h.identity), effectContext(h.identity));
  await h.waitWrites(5);
  await h.receive({ id: "lifecycle:2", result: {} });
  await h.receive(terminalTurn);
  expect(h.control.commands).toEqual([77]);
  await h.waitWrites(6);
  h.control.commands = [];
  await h.receive({ id: "lifecycle:3", result: {} });
  const result = await cancel;
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.value.quiescent).toBe(true);
  expect(h.control.kills).toBe(0);
  expect(h.write.frames()[0]).toMatchObject({ params: { capabilities: { experimentalApi: true } } });
});

test("clean failure falls back to lane-host command tree kill", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  h.control.commands = [77];
  const pending = h.recovery.cancel(effectContext(h.identity), effectContext(h.identity));
  await finishCancel(h, true);
  const result = await pending;
  expect(result.ok).toBe(true);
  if (result.ok)
    expect(result.value).toMatchObject({ clean: { ok: false }, killed: { killed: 1, pids: [77] }, quiescent: true });
  expect(h.order.indexOf("thread/backgroundTerminals/clean")).toBeLessThan(h.order.indexOf("kill"));
  expect(JSON.stringify(result)).not.toContain("synthetic-secret");
});

test("clean timeout is scheduler-bounded and a surviving process prevents quiescence", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  h.control.commands = [77];
  h.control.keepAfterKill = true;
  const pending = h.recovery.cancel(effectContext(h.identity), effectContext(h.identity));
  await h.waitWrites(5);
  await h.receive(terminalTurn);
  await h.waitWrites(6);
  h.scheduler.advance(1000);
  const result = await pending;
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.value).toMatchObject({ clean: { ok: false }, quiescent: false });
  expect(h.control.kills).toBe(1);
});

test("EOF before terminal keeps the active turn unknown and cannot claim cancellation success", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const interrupt = await h.session.interrupt(effectContext(h.identity));
  expect(interrupt.ok).toBe(true);
  const fixture = loadFixture(`${import.meta.dir}/fixtures/codex-recovery-eof-0.173.0.ndjson`);
  for (const record of fixture.records) await h.receive(record.frame);
  h.session.eof();
  await h.session.checkpoint();
  expect(h.events.filter((event) => event.type === "session.error")).toMatchObject(fixture.expected);
  const snapshot = await h.session.close();
  expect(snapshot).toMatchObject({ state: "closed", activeTurnId: "turn", openItems: ["item"] });
  expect(h.events.filter((event) => event.type === "turn.completed")).toEqual([]);
  expect((await h.session.send({ text: "retry" }, effectContext(h.identity))).ok).toBe(false);
  expect(h.events.findLast((e) => e.type === "session.error")).toMatchObject({
    type: "session.error",
    code: "transport_lost",
  });
});

test("fresh process resume reapplies sandbox/policy and emits no hydrated work", async () => {
  const identity = testIdentity({ connEpoch: 2 }),
    h = await recoveryFixture(identity);
  const pending = h.session.resume({ threadId: "thread", by: "owner", previousConnEpoch: 1 }, effectContext(identity));
  await h.waitWrites(3);
  expect(h.write.frames()[2]).toMatchObject({
    method: "thread/resume",
    params: { threadId: "thread", sandbox: "read-only", approvalPolicy: "on-request", approvalsReviewer: "user" },
  });
  const fixture = loadFixture(`${import.meta.dir}/fixtures/codex-recovery-resume-0.173.0.ndjson`);
  expect(h.write.frames()[2]).toEqual(fixture.records[0]?.frame);
  await h.receive(fixture.records[1]?.frame);
  expect((await pending).ok).toBe(true);
  expect(h.events).toMatchObject(fixture.expected);
  expect(h.book.snapshot().requests).toEqual([]);
  expect(h.order).toContain("isolation-before");
  expect(h.order).toContain("isolation-after:thread");
  await h.session.send({ text: "new authorized turn" }, effectContext(identity));
  expect(h.write.frames()[3]).toMatchObject({
    method: "turn/start",
    params: { sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" } },
  });
});

test.each([-1, 1, 2, 3])("resume rejects non-fresh prior epoch %s without bytes", async (previousConnEpoch) => {
  const h = await recoveryFixture(testIdentity({ connEpoch: 1 }));
  expect(
    (await h.session.resume({ threadId: "thread", by: "owner", previousConnEpoch }, effectContext(h.identity))).ok,
  ).toBe(false);
  expect(h.write.attempts).toHaveLength(2);
});

test.each(["thread", "cwd", "policy"])("resume rejects returned %s mismatch", async (field) => {
  const h = await recoveryFixture(testIdentity({ connEpoch: 2 }));
  const pending = h.session.resume(
    { threadId: "thread", by: "recovery_policy", previousConnEpoch: 1 },
    effectContext(h.identity),
  );
  await h.waitWrites(3);
  const mismatch = loadFixture(`${import.meta.dir}/fixtures/codex-recovery-resume-mismatch-0.173.0.ndjson`);
  if (field === "thread") await h.receive(mismatch.records[0]?.frame);
  else
    await h.receive({
      id: "lifecycle:0",
      result: {
        ...recoveryThread,
        ...(field === "cwd" ? { cwd: "/other" } : { approvalPolicy: "never" }),
      },
    });
  expect((await pending).ok).toBe(false);
  expect(h.events.some((event) => event.type === "session.resumed")).toBe(false);
});

test("live-host catch-up restores active requests without initialize, resume or resend", async () => {
  const first = await recoveryFixture();
  await activeRecovery(first, true);
  const checkpoint = await first.session.checkpoint();
  const attached = await recoveryFixture(first.identity, first.store, false);
  const offset = checkpoint.journal.offset;
  const result = await attached.session.restoreLive(checkpoint, {
    identity: first.identity,
    hostAlive: true,
    initialized: true,
    through: offset + 2,
    records: [
      { line: JSON.stringify(terminalTurn), source: first.source(offset + 1) },
      { line: JSON.stringify(clearedRequest), source: first.source(offset + 2) },
    ],
  });
  expect(result.ok).toBe(true);
  expect(attached.write.frames()).toEqual([]);
  expect(attached.session.snapshot().openRequests).toEqual([]);
  expect(attached.events.map((event) => event.type)).toEqual(["turn.completed", "request.resolved"]);
  expect(attached.book.snapshot().requests[0]?.state).toBe("cleared");
  expect(attached.order).toEqual(["isolation-before", "isolation-after:thread"]);
});

test("live restore retains typed pending server IDs and does not re-arm an unknown response", async () => {
  const first = await recoveryFixture();
  await activeRecovery(first, true);
  const entry = first.book.snapshot().requests[0];
  if (entry === undefined) throw new Error("fixture_request_missing");
  await first.resolution.queue(entry.requestKey, 1, "accept", approvalContext(first.identity, entry.requestKey));
  await first.book.transition(entry.requestKey, 2, (current) => ({
    ok: true,
    value: { ...current, state: "sending" },
  }));
  const checkpoint = await first.session.checkpoint();
  const attached = await recoveryFixture(first.identity, first.store, false);
  expect(
    (
      await attached.session.restoreLive(checkpoint, {
        identity: first.identity,
        hostAlive: true,
        initialized: true,
        through: checkpoint.journal.offset,
        records: [],
      })
    ).ok,
  ).toBe(true);
  expect((await attached.resolution.send(entry.requestKey, 3)).ok).toBe(false);
  const effect = first.book.lookup(entry.requestKey)?.effect;
  if (effect === undefined) throw new Error("fixture_effect_missing");
  expect(attached.session.snapshot().inFlight).toContainEqual({
    outboxId: effect.outboxId,
    op: "respond",
    outcome: "unknown",
  });
  expect(attached.write.frames()).toEqual([]);
});

test("an unknown turn submission cannot be resent after a live core restart", async () => {
  const first = await recoveryFixture();
  await startRecovery(first);
  const ctx = effectContext(first.identity);
  first.write.queue("throw");
  expect((await first.session.send({ text: "once" }, ctx)).ok).toBe(false);
  const checkpoint = await first.session.checkpoint();
  const attached = await recoveryFixture(first.identity, first.store, false);
  expect(
    (
      await attached.session.restoreLive(checkpoint, {
        identity: first.identity,
        hostAlive: true,
        initialized: true,
        through: checkpoint.journal.offset,
        records: [],
      })
    ).ok,
  ).toBe(true);
  expect((await attached.session.send({ text: "once" }, ctx)).ok).toBe(false);
  expect((await attached.session.send({ text: "new" }, effectContext(first.identity))).ok).toBe(false);
  expect(attached.write.frames()).toEqual([]);
  expect(attached.session.snapshot().state).toBe("turn_requested");
});

test.each(["identity", "policy", "incomplete", "order", "isolation"])(
  "live recovery refuses %s mismatch",
  async (fault) => {
    const first = await recoveryFixture();
    await activeRecovery(first);
    const checkpoint = await first.session.checkpoint();
    const attached = await recoveryFixture(first.identity, first.store, false);
    if (fault === "isolation") attached.control.isolation = false;
    const result = await attached.session.restoreLive(
      fault === "policy" ? { ...checkpoint, lifecycle: { ...checkpoint.lifecycle, policy: "different" } } : checkpoint,
      {
        identity: fault === "identity" ? { ...first.identity, connEpoch: 2 } : first.identity,
        hostAlive: true,
        initialized: true,
        through: fault === "incomplete" ? checkpoint.journal.offset + 1 : checkpoint.journal.offset,
        records:
          fault === "order"
            ? [{ line: JSON.stringify(terminalTurn), source: first.source(checkpoint.journal.offset) }]
            : [],
      },
    );
    expect(result.ok).toBe(false);
    expect((await attached.session.send({ text: "forbidden" }, effectContext(first.identity))).ok).toBe(false);
    expect(attached.write.frames()).toEqual([]);
  },
);

test("process exit publishes loss with the last active turn and never invents its outcome", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  h.session.exit(17, "SIGTERM");
  await h.session.checkpoint();
  expect(h.events.find((event) => event.type === "process.exited")).toMatchObject({
    type: "process.exited",
    code: 17,
    signal: "SIGTERM",
    activeTurnId: "turn",
    openItems: ["item"],
  });
  expect(h.events.filter((event) => event.type === "turn.completed")).toEqual([]);
  expect(h.session.snapshot()).toMatchObject({ state: "closed", activeTurnId: "turn" });
});

test("old epoch pending requests never become answerable in a new process", async () => {
  const first = await recoveryFixture();
  await activeRecovery(first, true);
  const checkpoint = await first.session.checkpoint();
  const next = await recoveryFixture({ ...first.identity, connEpoch: 2 });
  expect(
    (
      await next.session.restoreLive(checkpoint, {
        identity: first.identity,
        hostAlive: true,
        initialized: true,
        through: checkpoint.journal.offset,
        records: [],
      })
    ).ok,
  ).toBe(false);
  expect(next.book.snapshot().requests).toEqual([]);
  expect(next.transport.restore(checkpoint.transport).ok).toBe(false);
});

test("invented historical flags cannot suppress live journal notifications", async () => {
  const first = await recoveryFixture();
  await activeRecovery(first);
  const checkpoint = await first.session.checkpoint(),
    offset = checkpoint.journal.offset + 1;
  const attached = await recoveryFixture(first.identity, first.store, false);
  expect(
    (
      await attached.session.restoreLive(checkpoint, {
        identity: first.identity,
        hostAlive: true,
        initialized: true,
        through: offset,
        records: [
          {
            line: JSON.stringify({ ...terminalTurn, params: { ...terminalTurn.params, historical: true } }),
            source: first.source(offset),
          },
        ],
      })
    ).ok,
  ).toBe(true);
  expect(attached.events).toMatchObject([{ type: "turn.completed", status: "interrupted" }]);
  expect(attached.session.snapshot().activeTurnId).toBeUndefined();
  expect(attached.write.frames()).toEqual([]);
});

test("duplicate cancellation cannot resend an uncertain cleanup", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  const ctx = effectContext(h.identity),
    cleanup = effectContext(h.identity);
  const pending = h.recovery.cancel(ctx, cleanup);
  await h.waitWrites(5);
  await h.receive(terminalTurn);
  await h.waitWrites(6);
  h.scheduler.advance(1000);
  expect(await h.recovery.cancel(ctx, cleanup)).toEqual(await pending);
  expect(
    h.write.frames().filter((frame) => isPlainObject(frame) && frame["method"] === "thread/backgroundTerminals/clean"),
  ).toHaveLength(1);
});
