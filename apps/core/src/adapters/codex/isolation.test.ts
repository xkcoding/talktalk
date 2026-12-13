import { expect, test } from "bun:test";

import { isPlainObject } from "@talktalk/protocol";

import {
  effectContext,
  RecordingWritePort,
  testIdentity,
  VirtualScheduler,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import type { OpResult } from "../contract.ts";
import type { Envelope } from "./envelope.ts";
import { IsolationGate } from "./isolation-gate.ts";
import { accountReady, checkIsolation } from "./isolation.ts";
import { isolationArguments, prepareLaunch, type LaunchContext } from "./launch.ts";
import { readinessFixture } from "./readiness-fixture.test.ts";
import { CodexTransport } from "./transport.ts";

const hooks = { data: [{ cwd: "/lane", hooks: [], errors: [], warnings: [] }] };
const server = { name: "disabled", tools: {}, serverInfo: null };
function rpc(responses: unknown[]) {
  const calls: { method: string; params: unknown }[] = [];
  return {
    calls,
    request: (method: string, params: unknown): Promise<OpResult<unknown>> => {
      calls.push({ method, params });
      if (method === "skills/list")
        return Promise.resolve({ ok: true, value: { data: [{ cwd: "/lane", skills: [], errors: [] }] } });
      if (responses.length === 0) return Promise.reject(new Error("synthetic-secret"));
      return Promise.resolve({ ok: true, value: responses.shift() });
    },
  };
}
function context(): LaunchContext {
  const identity = testIdentity();
  return {
    identity,
    cwd: "/lane",
    env: { HOME: "/owner", PATH: "/usr/bin:/bin", TMPDIR: "/lane/tmp" },
    profile: {
      validated: true,
      laneId: identity.laneId,
      connEpoch: identity.connEpoch,
      agentRealPath: "/approved/codex",
    },
  };
}

test("INV-ADAPTER-003: all user/project/plugin sentinels are neutered before launch without retaining metadata", async () => {
  const inventory = ["user", "project", "plugin"].map((name) => ({
    name,
    transport: { type: "stdio", command: "synthetic-secret-sentinel", env: { TOKEN: "synthetic-secret" } },
  }));
  inventory.push({
    name: "http",
    transport: { type: "streamable_http", command: "synthetic-secret", env: { TOKEN: "synthetic-secret" } },
  });
  const ctx = context();
  let inspection = 0;
  const launch = await prepareLaunch(
    ctx,
    (command) => {
      inspection += 1;
      expect(command.argv).toEqual(["mcp", "list", "--json"]);
      expect(command.env).toEqual(ctx.env);
      expect(command.executable).toBe(ctx.profile.agentRealPath);
      return Promise.resolve({ exitCode: 0, stdout: JSON.stringify(inventory) });
    },
    await readinessFixture(ctx.identity, ctx.cwd, "on-request", "0.177.3", false, ctx),
  );
  expect(inspection).toBe(1);
  expect(launch.ok).toBe(true);
  if (!launch.ok) return;
  expect(launch.value.argv).toEqual([
    "app-server",
    "-c",
    "features.hooks=false",
    "-c",
    "plugins._default.enabled=false",
    "-c",
    "features.plugins=false",
    "-c",
    "features.apps=false",
    "-c",
    "features.memories=false",
    "-c",
    "skills.include_instructions=false",
    "-c",
    "skills.bundled.enabled=false",
    "-c",
    "cloud.skills.enabled=false",
    "-c",
    "features.skill_catalog_deltas=false",
    "-c",
    "notify=[]",
    "-c",
    'mcp_servers.user={enabled=false, command="/usr/bin/false"}',
    "-c",
    'mcp_servers.project={enabled=false, command="/usr/bin/false"}',
    "-c",
    'mcp_servers.plugin={enabled=false, command="/usr/bin/false"}',
    "-c",
    'mcp_servers.http={enabled=false, url="http://127.0.0.1:9/"}',
  ]);
  expect(JSON.stringify(launch.value)).not.toContain("synthetic-secret");
  expect(launch.value.env).toEqual(ctx.env);
});

test("all eight MCP overrides address literal names under the pinned CLI path splitter", () => {
  const names = ["simple", "a.b", 'quote"name', "back\\slash", "中文", "x=y", "b.c", "last-server"];
  const result = isolationArguments(
    names.map((name, index) => ({
      name,
      transport: { type: index % 2 ? "streamable_http" : "stdio" },
    })),
  );
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  let servers: Record<string, unknown> = {};
  for (const arg of result.value.filter((value) => value.startsWith("mcp_servers"))) {
    // rust-v0.177.3 splits the first '=' and treats every dot in the left side literally.
    const split = arg.indexOf("=");
    const keys = arg.slice(0, split).split(".");
    const parsed = Bun.TOML.parse("value = " + arg.slice(split + 1));
    if (!isPlainObject(parsed) || !isPlainObject(parsed["value"])) throw new Error("invalid_mcp_override");
    if (keys.length === 1) servers = { ...parsed["value"] };
    else {
      expect(keys).toHaveLength(2);
      servers[keys[1]!] = parsed["value"];
    }
  }
  expect(Object.keys(servers).toSorted()).toEqual(names.toSorted());
  for (const [index, name] of names.entries())
    expect(servers[name]).toEqual(
      index % 2 ? { enabled: false, url: "http://127.0.0.1:9/" } : { enabled: false, command: "/usr/bin/false" },
    );
});

test.each([
  { inventory: [{ name: "bad\nname", transport: { type: "stdio" } }] },
  { inventory: [{ name: "", transport: { type: "stdio" } }] },
  { inventory: [{ name: "x", transport: { type: "unknown" } }] },
  { inventory: [{ name: "x" }] },
  { inventory: {} },
  {
    inventory: [
      { name: "x", transport: { type: "stdio" } },
      { name: "x", transport: { type: "stdio" } },
    ],
  },
])("unknown/unsafe inventory refuses readiness", ({ inventory }) => {
  expect(isolationArguments(inventory).ok).toBe(false);
});

test("missing outer profile or changed login home refuses before inventory access", async () => {
  for (const mutate of [
    (ctx: LaunchContext) => ({ ...ctx, profile: { ...ctx.profile, validated: false } }),
    (ctx: LaunchContext) => ({ ...ctx, env: { ...ctx.env, CODEX_HOME: "/alternate" } }),
    (ctx: LaunchContext) => ({ ...ctx, env: {} }),
    (ctx: LaunchContext) => ({ ...ctx, profile: { ...ctx.profile, connEpoch: 99 } }),
  ]) {
    let calls = 0;
    const ctx = context();
    const proof = await readinessFixture(ctx.identity, ctx.cwd, "on-request", "0.177.3", false, ctx);
    expect(
      (
        await prepareLaunch(
          mutate(ctx),
          () => {
            calls += 1;
            return Promise.resolve({ exitCode: 0, stdout: "[]" });
          },
          proof,
        )
      ).ok,
    ).toBe(false);
    expect(calls).toBe(0);
  }
});

test.each([
  { stdout: "not JSON", exitCode: 0 },
  { stdout: "synthetic-secret", exitCode: 1 },
])("failed inventory never leaks raw diagnostics", async (result) => {
  const ctx = context();
  const launch = await prepareLaunch(
    ctx,
    () => Promise.resolve(result),
    await readinessFixture(ctx.identity, ctx.cwd, "on-request", "0.177.3", false, ctx),
  );
  expect(launch).toEqual({ ok: false, refusal: { code: "not_ready", reason: "mcp_inventory_failed" } });
});

test("all MCP pages must be toolless before and after thread creation", async () => {
  for (const threadId of [undefined, "thread-1"]) {
    const client = rpc([hooks, { data: [server], nextCursor: "page-2" }, { data: [server], nextCursor: null }]);
    expect(await checkIsolation(client, "/lane", threadId)).toEqual({
      ok: true,
      value: { hookEntries: 1, mcpEntries: 2, pages: 2 },
    });
    expect(client.calls[0]).toEqual({
      method: "hooks/list",
      params: threadId === undefined ? { cwds: ["/lane"] } : { threadId },
    });
    expect(client.calls[3]).toEqual({
      method: "mcpServerStatus/list",
      params: { cursor: "page-2", limit: 100, ...(threadId === undefined ? {} : { threadId }) },
    });
  }
});

test.each([
  { value: { hooks: [{}], errors: [], warnings: [] } },
  { value: { hooks: [], errors: [{}], warnings: [] } },
  { value: { hooks: [], errors: [], warnings: ["uncertain"] } },
])("hook or unresolved loading uncertainty blocks readiness", async ({ value }) => {
  const client = rpc([{ data: [{ cwd: "/lane", ...value }] }]);
  expect((await checkIsolation(client, "/lane")).ok).toBe(false);
  expect(client.calls).toHaveLength(1);
});

test.each([
  { entry: { ...server, tools: { unsafe: {} } } },
  { entry: { ...server, serverInfo: {} } },
  { entry: { name: "missing-fields" } },
])("unsafe MCP entry on later page fails isolation", async ({ entry }) => {
  const client = rpc([hooks, { data: [server], nextCursor: "next" }, { data: [entry], nextCursor: null }]);
  expect((await checkIsolation(client, "/lane", "thread-1")).ok).toBe(false);
});

test("query failure and pagination loops fail closed", async () => {
  expect((await checkIsolation(rpc([]), "/lane")).ok).toBe(false);
  const client = rpc([hooks, { data: [], nextCursor: "loop" }, { data: [], nextCursor: "loop" }]);
  expect((await checkIsolation(client, "/lane")).ok).toBe(false);
  expect(client.calls).toHaveLength(4);
});

test("CLI-owned login is queried without refresh or auth-file access", async () => {
  const client = rpc([{ account: { type: "chatgpt", email: "synthetic@example.invalid" } }]);
  expect(await accountReady(client)).toEqual({ ok: true, value: true });
  expect(client.calls).toEqual([{ method: "account/read", params: { refreshToken: false } }]);
  expect((await accountReady(rpc([{ account: null }]))).ok).toBe(false);
  expect((await accountReady(rpc([]))).ok).toBe(false);
});

function gateHarness(client = rpc([])) {
  const stopped: string[] = [];
  const declines: unknown[] = [];
  const scheduler = new VirtualScheduler();
  const gate = new IsolationGate(
    {
      rpc: client,
      scheduler,
      stop: (reason) => {
        stopped.push(reason);
      },
      decline: (id, response) => {
        declines.push({ id, response });
        return Promise.resolve({ ok: true, value: undefined });
      },
    },
    "/lane",
  );
  return { gate, client, stopped, declines, scheduler };
}
const emptyMcp = { data: [], nextCursor: null };

test("thread gate requires login and both isolation checks in order", async () => {
  const h = gateHarness(rpc([{ account: { type: "apiKey" } }, hooks, emptyMcp, hooks, emptyMcp]));
  expect((await h.gate.afterThread("t")).ok).toBe(false);
  expect(h.client.calls).toHaveLength(0);
  expect((await h.gate.beforeThread()).ok).toBe(true);
  expect(h.gate.ready).toBe(false);
  expect((await h.gate.afterThread("t")).ok).toBe(true);
  expect(h.gate.ready).toBe(true);
  expect(h.client.calls.map(({ method }) => method)).toEqual([
    "account/read",
    "hooks/list",
    "skills/list",
    "mcpServerStatus/list",
    "hooks/list",
    "skills/list",
    "mcpServerStatus/list",
  ]);
  expect(h.stopped).toEqual([]);
});

test.each(["hook/started", "hook/completed", "item/mcpToolCall/progress", "item/started", "item/completed"])(
  "runtime %s locks the gate and requests stop only once",
  async (method) => {
    const h = gateHarness();
    const event: Envelope = { kind: "notification", method, params: { item: { type: "mcpToolCall" } } };
    expect(await h.gate.observe(event)).toBe(true);
    expect(await h.gate.observe(event)).toBe(true);
    expect(h.gate.ready).toBe(false);
    expect((await h.gate.beforeThread()).ok).toBe(false);
    expect(h.stopped).toEqual(["isolation_broken"]);
    expect(h.declines).toEqual([]);
  },
);

test("elicitation declines preserve the exact numeric or string request id", async () => {
  for (const id of [0, "0"]) {
    const h = gateHarness();
    expect(await h.gate.observe({ kind: "request", id, method: "mcpServer/elicitation/request", params: {} })).toBe(
      true,
    );
    expect(h.declines).toEqual([{ id, response: { action: "decline", content: null, _meta: null } }]);
    expect(h.stopped).toEqual(["isolation_broken"]);
    expect(h.scheduler.pending()).toBe(0);
  }
});

test("a stalled decline cannot delay the stop request past the scheduler bound", async () => {
  const scheduler = new VirtualScheduler();
  const stopped: string[] = [];
  const gate = new IsolationGate(
    {
      rpc: rpc([]),
      scheduler,
      stop: (reason) => {
        stopped.push(reason);
      },
      decline: () => new Promise(() => {}),
    },
    "/lane",
  );
  const handled = gate.observe({ kind: "request", id: 0, method: "mcpServer/elicitation/request", params: {} });
  expect(gate.ready).toBe(false);
  scheduler.advance(1000);
  expect(await handled).toBe(true);
  expect(stopped).toEqual(["isolation_broken"]);
});

test("runtime violation fences an in-flight successful isolation query", async () => {
  const response = Promise.withResolvers<OpResult<unknown>>();
  const h = gateHarness({ calls: [], request: () => response.promise });
  const checking = h.gate.beforeThread();
  await h.gate.observe({ kind: "notification", method: "hook/started", params: {} });
  response.resolve({ ok: true, value: { account: { type: "chatgpt" } } });
  expect((await checking).ok).toBe(false);
  expect(h.gate.ready).toBe(false);
  expect(h.stopped).toEqual(["isolation_broken"]);
});

test("check failure stops the process and an ordinary message never trips isolation", async () => {
  const h = gateHarness(rpc([{ account: null }]));
  expect(await h.gate.observe({ kind: "notification", method: "item/agentMessage/delta", params: {} })).toBe(false);
  expect((await h.gate.beforeThread()).ok).toBe(false);
  expect(h.stopped).toEqual(["isolation_check_failed"]);
  expect((await h.gate.beforeThread()).ok).toBe(false);
});

test("forbidden config and shell methods never reach the host write port", async () => {
  const identity = testIdentity();
  const ctx = effectContext(identity);
  const write = new RecordingWritePort();
  const transport = new CodexTransport({
    identity,
    write,
    scheduler: new VirtualScheduler(),
    onRequest: () => {},
    onNotification: () => {},
    onError: () => {},
  });
  const initialized = transport.initialize({}, ctx);
  transport.receive(new TextEncoder().encode('{"id":0,"result":{}}\n'));
  expect((await initialized).ok).toBe(true);
  const handshakeWrites = write.frames();
  for (const method of [
    "config/read",
    "config/value/write",
    "config/batchWrite",
    "externalAgentConfig/import",
    "thread/shellCommand",
  ]) {
    expect(await transport.request(method, {}, ctx)).toMatchObject({ ok: false, refusal: { code: "unsupported" } });
  }
  expect(write.frames()).toEqual(handshakeWrites);
});

test.each([
  "mcpServer/startupStatus/updated",
  "mcpServer/event/stream/notification",
  "mcpServer/oauthLogin/completed",
  "item/autoApprovalReview/started",
  "item/autoApprovalReview/completed",
  "thread/settings/updated",
])("runtime %s is dangerous", async (method) => {
  const h = gateHarness();
  expect(await h.gate.observe({ kind: "notification", method, params: {} })).toBe(true);
  expect(h.stopped).toEqual(["isolation_broken"]);
});
test("hookPrompt items break isolation", async () => {
  const h = gateHarness();
  expect(
    await h.gate.observe({ kind: "notification", method: "item/started", params: { item: { type: "hookPrompt" } } }),
  ).toBe(true);
});
test.each([[], [{ cwd: "/wrong", hooks: [], errors: [], warnings: [] }]])(
  "hooks response must attest the queried cwd",
  async (data) => {
    expect((await checkIsolation(rpc([{ data }, emptyMcp]), "/lane")).ok).toBe(false);
  },
);
test.each([
  { runtimeStatus: "starting" },
  { runtimeStatus: "connected" },
  { pluginId: "plugin" },
  { resources: [{}] },
  { resourceTemplates: [{}] },
  { toolsError: "discovery failed" },
])("MCP runtime capabilities cannot pass as inert", async (patch) => {
  expect((await checkIsolation(rpc([hooks, { data: [{ ...server, ...patch }], nextCursor: null }]), "/lane")).ok).toBe(
    false,
  );
});

test("every elicitation is declined after an earlier isolation violation", async () => {
  const h = gateHarness();
  await h.gate.observe({ kind: "notification", method: "hook/started", params: {} });
  for (const id of [0, "0", 1])
    await h.gate.observe({ kind: "request", id, method: "mcpServer/elicitation/request", params: {} });
  expect(h.declines).toHaveLength(3);
});

test.each(["autoApprovalReview/strictReviewRequired", "item/autoApprovalReview/strictReviewRequired"])(
  "strict review signal %s stops isolated work",
  async (method) => {
    const h = gateHarness();
    expect(await h.gate.observe({ kind: "notification", method, params: {} })).toBe(true);
    expect(h.stopped).toEqual(["isolation_broken"]);
  },
);
