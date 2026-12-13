import { expect, test } from "bun:test";

import { isPlainObject } from "@talktalk/protocol";

import { testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import { isolationArguments, prepareLaunch, type LaunchContext } from "./launch.ts";
import { readinessFixture } from "./readiness-fixture.test.ts";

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
