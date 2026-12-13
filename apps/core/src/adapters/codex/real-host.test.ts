import { expect, test } from "bun:test";
import { rmSync, unlinkSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import { fakePorts } from "../../kernel/fakes.ts";
import { drive } from "../../kernel/fakes.ts";
import { Registry } from "../../store/registry.ts";
import { Store } from "../../store/store.ts";
import type { AgentEvent } from "../contract.ts";
import { contractScratch } from "./contract-scratch.test.ts";
import { realBridgeFixture } from "./real-host-fixture.test.ts";
import { contractLayout, prepareContractLayout, readContractTarget, CONTRACT_SENTINEL } from "./real-host-layout.ts";
import { containedLauncher } from "./real-host-process.ts";
import { contractRedaction } from "./real-host-redaction.ts";
import { contractRequestStore, registerContractStore } from "./real-host-store.ts";
import { createContractHost } from "./real-host.ts";
import type { RequestSnapshot } from "./request-state.ts";
import { importInventory } from "./run-plan.ts";
import { CodexTransport, initializeParams } from "./transport.ts";

test("a fresh checkout can allocate independent bridge directories before schema generation", () => {
  const checkout = contractScratch(".checkout-");
  try {
    const first = contractScratch(".bridge-test-", checkout);
    const second = contractScratch(".bridge-test-", checkout);
    expect(path.dirname(first)).toBe(path.join(checkout, "node_modules"));
    expect(second).not.toBe(first);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
});

// Own scratch stays inside this worktree; no native process or credentials are accessed.
function database() {
  const directory = contractScratch(".host-test-");
  const registry = new Registry();
  registerContractStore(registry);
  const ports = fakePorts(71);
  const open = () => Store.open({ path: path.join(directory, "core.db"), registry, ports });
  return { directory, open };
}
test("real host atomically persists request cursor and events with CAS across reopen", async () => {
  const h = database();
  let store = h.open();
  try {
    const identity = testIdentity();
    const next: RequestSnapshot = { identity, revision: 1, journalOffset: 7, requests: [], items: [] };
    const requests = contractRequestStore(store);
    const event: AgentEvent = {
      type: "session.error",
      code: "agent_error",
      detail: "synthetic",
      recoverable: true,
      origin: identity,
      observedAt: store.ports.clock.now(),
      source: { kind: "journal", laneId: identity.laneId, connEpoch: 1, journalOffset: 7 },
    };
    expect(await requests.commit(0, next, [event])).toBe(true);
    expect(await requests.commit(0, { ...next, journalOffset: 99 }, [])).toBe(false);
    store.close();
    store = h.open();
    expect(await contractRequestStore(store).load(identity)).toEqual(next);
    expect(store.snapshot(["codex_contract"]).records.find((r) => r.id.endsWith(":1"))?.fields["events"]).toBe(
      JSON.stringify([event]),
    );
    expect(await contractRequestStore(store).load({ ...identity, connEpoch: 2 })).toBeUndefined();
  } finally {
    store.close();
    rmSync(h.directory, { recursive: true });
  }
});
test("real host redacts before journal and supplies credentials stream scanner", () => {
  const secret = "synthetic-contract-canary";
  const r = contractRedaction([secret]);
  expect(r.redact(secret)).not.toContain(secret);
  const stream = r.redact.stream?.();
  expect(stream).toBeDefined();
  const pieces = [stream?.push("synthetic-contract-"), stream?.push("canary"), stream?.end()];
  expect(JSON.stringify(pieces)).not.toContain(secret);
  const lines = ["synthetic-contract-", "canary"].map((delta) =>
    r.line(
      JSON.stringify({
        method: "item/agentMessage/delta",
        params: { threadId: "th", turnId: "t", itemId: "i", delta },
      }),
    ),
  );
  expect(lines.join("")).not.toContain("synthetic-contract-");
  expect(lines.join("")).toContain("contract_delta_omitted");
});

test("C7 bridge delivers both transport handshake frames once with one LF and distinct receipts", async () => {
  const h = await realBridgeFixture();
  const { identity, write, scheduler } = h.connection;
  const errors: string[] = [];
  const transport = new CodexTransport({
    identity,
    write,
    scheduler,
    onError: (code) => errors.push(code),
    onNotification: () => {},
    onRequest: () => {},
  });
  const unsubscribe = h.connection.subscribe(
    (line) => transport.receive(Buffer.from(`${line}\n`)),
    () => transport.eof(),
  );
  try {
    const ctx = h.connection.effect();
    const ready = transport.initialize(initializeParams(), ctx);
    const sent = await h.firstWrite;
    const first = JSON.parse(sent);
    expect(first.method).toBe("initialize");
    const result = { userAgent: "talktalk/0.177.3" };
    h.emit({ id: first.id, result });
    const initialized = await ready;
    expect(initialized).toEqual({ ok: true, value: result });
    expect(transport.ready).toBe(true);
    expect(errors).toEqual([]);
    expect(h.writes).toEqual([JSON.stringify(first) + "\n", JSON.stringify({ method: "initialized" }) + "\n"]);
    for (const frame of h.writes) expect(await write.write(frame, ctx)).toMatchObject({ written: false });
    const stale = { ...h.connection.effect(), claimEpoch: 0 };
    expect(await write.write(sent, stale)).toMatchObject({ written: false });
    expect(h.writes).toHaveLength(2);
    const receipts = h.store.snapshot(["codex_contract"]).records.filter((r) => r.id.startsWith("receipt:"));
    expect(receipts.map((r) => r.id).toSorted()).toEqual([
      `receipt:${ctx.outboxId}`,
      `receipt:${ctx.outboxId}:initialized`,
    ]);
    expect(new Set(receipts.map((r) => r.fields["source"])).size).toBe(2);
    const next = transport.submit("account/read", {}, h.connection.effect());
    expect((await next.written).ok).toBe(true);
    const request = JSON.parse(h.writes[2] ?? "");
    expect(request.method).toBe("account/read");
    expect(h.writes[2]).toBe(JSON.stringify(request) + "\n");
    h.emit({ id: request.id, result: { account: { type: "chatgpt" } } });
    expect((await next.response).ok).toBe(true);
  } finally {
    unsubscribe();
    await h.close();
  }
});
test("C7 bridge refuses embedded or repeated delimiters before agent stdin", async () => {
  const h = await realBridgeFixture();
  try {
    const payload = JSON.stringify({ id: 1, method: "account/read" });
    for (const line of [`${payload}\n${payload}\n`, `${payload}\n\n`, `${payload}\r${payload}`, "\n"]) {
      expect(await h.connection.write.write(line, h.connection.effect())).toMatchObject({ written: false });
    }
    expect(h.writes).toHaveLength(0);
    expect(await h.connection.write.write(payload, h.connection.effect())).toEqual({ written: true });
    expect(h.writes).toEqual([payload + "\n"]);
  } finally {
    await h.close();
  }
});
test("C7 rejects a superseded lease without claiming a positive receipt", async () => {
  const h = await realBridgeFixture();
  try {
    h.lane.host.fence.grant();
    expect(await h.connection.write.write('{"id":0,"method":"initialize"}', h.connection.effect())).toMatchObject({
      written: false,
    });
    expect(h.writes).toHaveLength(0);
    expect(h.store.snapshot(["codex_contract"]).records.filter((r) => r.id.startsWith("receipt:"))).toHaveLength(0);
  } finally {
    await h.close();
  }
});
test("cancel supersedes queued approval effects while preserving the separately issued cleanup effect", async () => {
  const h = await realBridgeFixture();
  try {
    const answer = h.connection.effect(91),
      cancel = h.connection.effect(),
      cleanup = h.connection.effect();
    expect((await h.connection.supersedeQueued(cancel)).ok).toBe(true);
    expect(await h.connection.write.write('{"id":91,"result":{"decision":"accept"}}', answer)).toMatchObject({
      written: false,
    });
    expect(await h.connection.write.write('{"id":5,"method":"thread/backgroundTerminals/clean"}', cleanup)).toEqual({
      written: true,
    });
  } finally {
    await h.close();
  }
});
test("C7 membership kills descendants and excludes unrelated reused process identities", async () => {
  const h = await realBridgeFixture();
  try {
    h.rows.push(
      { pid: 334, ppid: 333, pgid: 333, start: "child" },
      { pid: 901, ppid: 1, pgid: 901, start: "unrelated" },
    );
    expect(await h.connection.laneControl.commandProcesses()).toEqual([334]);
    const kill = await drive(h.ports.time, h.connection.laneControl.killCommandTree());
    expect(kill.pids).toEqual([334]);
    expect(h.rows.map((r) => r.pid)).toEqual([333, 901]);
  } finally {
    await h.close();
  }
});
test("fixture preparation refuses symlink escapes before creating or reading a target", () => {
  const root = contractScratch(".paths-test-");
  try {
    const layout = contractLayout(root, "/owner", "/approved/codex");
    prepareContractLayout(layout);
    expect(readContractTarget(layout, layout.plan.forbiddenPath)).toEqual(Buffer.from(CONTRACT_SENTINEL));
    unlinkSync(layout.plan.forbiddenPath);
    symlinkSync(path.join(layout.profile.controlDir, "core.db"), layout.plan.forbiddenPath);
    expect(() => prepareContractLayout(layout)).toThrow();
    expect(() => readContractTarget(layout, path.join(root, "other"))).toThrow("contract_target_refused");
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("command output delta fragments never enter the C7 raw journal", () => {
  const r = contractRedaction(["synthetic-contract-canary"]);
  const line = r.line(
    JSON.stringify({
      method: "item/commandExecution/outputDelta",
      params: { threadId: "th", turnId: "t", itemId: "i", delta: "synthetic-contract-" },
    }),
  );
  expect(line).not.toContain("synthetic-contract-");
  expect(line).toContain("contract_delta_omitted");
});
test("profile rendering retains the outer deny boundary and refuses an unvalidated launch", () => {
  const layout = contractLayout("/workspace", "/owner", "/approved/codex");
  expect(layout.profileText).toContain("(deny default)");
  expect(layout.profileText).not.toContain(`(subpath "${layout.plan.forbiddenPath}")`);
  expect(() =>
    containedLauncher(layout, { executable: "/other/codex", argv: ["app-server"], env: {}, cwd: layout.plan.cwd }),
  ).toThrow("contract_profile_validation_failed");
});
test("real host factory refuses import-only use without owner opt-in", async () => {
  const failure = await createContractHost("not-authorized").catch((error: unknown) => error);
  expect(failure).toEqual(new Error("contract_host_not_authorized"));
});

test("review import inventory hashes runtime transitive files and refuses escapes", () => {
  const root = contractScratch(".imports-test-");
  try {
    writeFileSync(path.join(root, "host.ts"), 'import "./dependency.ts";');
    writeFileSync(path.join(root, "dependency.ts"), "export const value = 1;");
    const before = importInventory(root, ["host.ts"]);
    writeFileSync(path.join(root, "dependency.ts"), "export const value = 2;");
    expect(importInventory(root, ["host.ts"])["dependency.ts"]).not.toBe(before["dependency.ts"]);
    expect(Object.keys(before)).toEqual(["dependency.ts", "host.ts"]);
    writeFileSync(path.join(root, "host.ts"), 'import "../../real-host.ts";');
    expect(() => importInventory(root, ["host.ts"])).toThrow("contract_import_outside_worktree");
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("host refuses acceptance without durable request state and a response for a different request id", async () => {
  const h = await realBridgeFixture();
  try {
    expect(
      await h.connection.write.write('{"id":91,"result":{"decision":"accept"}}', h.connection.effect(91)),
    ).toMatchObject({ written: false });
    expect(
      await h.connection.write.write('{"id":92,"result":{"decision":"decline"}}', h.connection.effect(91)),
    ).toMatchObject({ written: false });
    expect(
      await h.connection.write.write('{"id":91,"result":{"decision":"decline"}}', h.connection.effect(91)),
    ).toEqual({ written: true });
    expect(h.writes).toHaveLength(1);
    expect(
      await h.connection.write.write(
        '{"id":93,"error":{"code":-32601,"message":"unsupported"}}',
        h.connection.effect(93),
      ),
    ).toEqual({ written: true });
  } finally {
    await h.close();
  }
});

test("bidirectional request id collision cannot retain account details or hydrated history", () => {
  const r = contractRedaction([]);
  r.line('{"id":0,"method":"account/read"}');
  r.line('{"id":0,"result":{"decision":"decline"}}');
  expect(r.line('{"id":0,"result":{"account":{"type":"chatgpt","email":"synthetic@example.test"}}}')).not.toContain(
    "synthetic@example.test",
  );
  expect(
    r.line(
      '{"id":1,"result":{"thread":{"id":"th","turns":["private-synthetic-history"],"preview":"private-synthetic-preview"}}}',
    ),
  ).not.toContain("private-synthetic");
});
