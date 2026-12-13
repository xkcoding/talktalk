import { expect, test } from "bun:test";

import {
  effectContext,
  HeldWritePort,
  RecordingWritePort,
  testIdentity,
  VirtualScheduler,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import type { WritePort } from "../contract.ts";
import { CodexProtocolGuard } from "./protocol-guard.ts";
import { recoveryFixture, startRecovery } from "./recovery-fixture.test.ts";
import { CodexTransport } from "./transport.ts";

function fixture(write: WritePort = new RecordingWritePort(), missing = false) {
  const identity = testIdentity(),
    scheduler = new VirtualScheduler();
  const errors: string[] = [],
    diagnostics: string[] = [];
  const source = { kind: "journal" as const, laneId: identity.laneId, connEpoch: identity.connEpoch, journalOffset: 1 };
  let protocol: CodexProtocolGuard;
  const transport = new CodexTransport({
    identity,
    scheduler,
    write,
    onRequest: (frame) => protocol.observe(frame, source),
    onNotification: (frame) => protocol.observe(frame, source),
    onError: (code) => errors.push(code),
  });
  protocol = new CodexProtocolGuard({
    scheduler,
    transport,
    context: () => (missing ? undefined : effectContext(identity)),
    onError: () => errors.push("session.error"),
    diagnostic: (code) => diagnostics.push(code),
  });
  const receive = (frame: unknown) => transport.receive(new TextEncoder().encode(`${JSON.stringify(frame)}\n`));
  return { receive, transport, scheduler, errors, diagnostics, write };
}

test.each([0, "0"])("unknown request retains typed ID %p and sends only -32601", (id) => {
  const write = new RecordingWritePort(),
    h = fixture(write);
  h.receive({ id, method: "unknown-synthetic-secret", params: { secret: "synthetic-secret" } });
  expect(write.frames()).toEqual([{ id, error: { code: -32601, message: "Method not supported" } }]);
  expect(h.errors).toContain("session.error");

  expect(JSON.stringify(h.errors)).not.toContain("synthetic-secret");
});

test("unknown request blocked write closes at exactly 1000 injected milliseconds", () => {
  const h = fixture(new HeldWritePort());
  h.receive({ id: 0, method: "new/request", params: {} });
  h.scheduler.advance(999);
  expect(h.transport.closed).toBe(false);
  h.scheduler.advance(1);
  expect(h.transport.closed).toBe(true);
  expect(h.errors).toContain("unsupported_request_timeout");
});

test("missing response effect closes without writing an invented effect", () => {
  const write = new RecordingWritePort(),
    h = fixture(write, true);
  h.receive({ id: 0, method: "new/request", params: {} });
  expect(write.frames()).toEqual([]);
  expect(h.transport.closed).toBe(true);
  expect(h.scheduler.pending()).toBe(0);
});

test("unknown notifications emit at most 64 fixed diagnostics with no outbound response", () => {
  const write = new RecordingWritePort(),
    h = fixture(write);
  for (let index = 0; index < 100; index++) h.receive({ method: `secret-${index}`, params: {} });
  expect(h.diagnostics).toEqual(Array.from({ length: 64 }, () => "unknown_notification"));
  expect(write.frames()).toEqual([]);
  expect(h.errors).toEqual([]);
});

test("composed session surfaces session.error and fences work on an unknown request", async () => {
  const h = await recoveryFixture();
  await startRecovery(h);
  await h.receive({ id: "unknown", method: "unknown/request", params: {} });
  expect(h.lifecycle.workReady).toBe(false);
  expect(h.events).toContainEqual(
    expect.objectContaining({ type: "session.error", detail: "unsupported_server_request" }),
  );
  expect(h.write.frames().at(-1)).toEqual({ id: "unknown", error: { code: -32601, message: "Method not supported" } });
});

test("ignored notifications advance all reconnect cursors without interpreting unknown payloads", async () => {
  const h = await recoveryFixture();
  await startRecovery(h);
  await h.receive({ method: "unknown/notice", params: "synthetic-secret" });
  const saved = await h.session.checkpoint();
  expect(saved.lifecycle.offset).toBe(saved.journal.offset);
  expect(saved.requests.journalOffset).toBe(saved.journal.offset);
  expect(h.lifecycle.workReady).toBe(true);
  expect(JSON.stringify(saved)).not.toContain("synthetic-secret");
});
