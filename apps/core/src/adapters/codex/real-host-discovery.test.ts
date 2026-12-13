import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { decodeEnvelope } from "./envelope.ts";
import { checkIsolation } from "./isolation.ts";
import { realBridgeFixture } from "./real-host-fixture.test.ts";
import { contractRedaction } from "./real-host-redaction.ts";

test("C7 discovery journal excludes unregistered path secrets while live isolation retains page evidence", async () => {
  const h = await realBridgeFixture();
  const marker = "synthetic-private-discovery-path";
  const payloads = [
    { data: [{ cwd: h.layout.plan.cwd, hooks: [], errors: [], warnings: [], private: marker }] },
    { data: [{ cwd: h.layout.plan.cwd, skills: [], errors: [], private: marker }] },
    {
      data: [
        {
          tools: {},
          serverInfo: null,
          toolsError: null,
          runtimeStatus: "disabled",
          pluginId: null,
          resources: [],
          resourceTemplates: [],
          httpUrl: `https://example.test/${marker}/mcp`,
          name: marker,
        },
      ],
      nextCursor: marker,
    },
    { data: [], nextCursor: null },
  ];
  const delivered: unknown[] = [];
  try {
    for (const [id, result] of payloads.entries()) {
      const method = id === 0 ? "hooks/list" : id === 1 ? "skills/list" : "mcpServerStatus/list";
      const params = id < 2 ? { cwds: [h.layout.plan.cwd] } : { cursor: id === 2 ? null : marker };
      expect(await h.connection.write.write(JSON.stringify({ id, method, params }), h.connection.effect())).toEqual({
        written: true,
      });
      const received = Promise.withResolvers<string>();
      const unsubscribe = h.connection.subscribe(
        (line) => received.resolve(line),
        () => {},
      );
      h.emit({ id, result });
      const frame = JSON.parse(await received.promise);
      delivered.push(frame.result);
      unsubscribe();
    }
    const journal = readFileSync(path.join(h.layout.profile.controlDir, "journal.ndjson"), "utf8");
    expect(journal).not.toContain(marker);
    expect(journal).not.toContain("httpUrl");
    expect(journal).toContain("contractDiscovery");
    for (const reply of delivered.slice(0, 2)) expect(reply).not.toHaveProperty("nextCursor");
    expect(delivered[2]).toHaveProperty("nextCursor", marker);
    expect(delivered[3]).toHaveProperty("nextCursor", null);
    expect(h.writes.at(-1)).toContain(marker);
    expect(readFileSync(path.join(h.layout.profile.controlDir, "journal.ndjson"), "utf8")).not.toContain(marker);
    let index = 0;
    const result = await checkIsolation(
      {
        request: async (method, params) => {
          if (method === "mcpServerStatus/list" && index === 3) expect(params).toMatchObject({ cursor: marker });
          return { ok: true, value: delivered[index++] };
        },
      },
      h.layout.plan.cwd,
    );
    expect(result).toEqual({ ok: true, value: { hookEntries: 1, mcpEntries: 1, pages: 2 } });
    expect(JSON.stringify(delivered[2])).not.toContain("httpUrl");
  } finally {
    await h.close();
  }
});

const secret = "synthetic-private-discovery-path";

test("unpaged discovery never retains injected cursors, even for empty results", async () => {
  const h = await realBridgeFixture();
  try {
    for (const method of ["skills/list", "hooks/list"]) {
      const id = method;
      await h.connection.write.write(JSON.stringify({ method, id, params: {} }), h.connection.effect());
      const received = Promise.withResolvers<string>();
      const unsubscribe = h.connection.subscribe(received.resolve, () => {});
      h.emit({ id, result: { data: [], nextCursor: secret } });
      expect(JSON.parse(await received.promise).result).toEqual({ data: [] });
      unsubscribe();
    }
  } finally {
    await h.close();
  }
});

test("only MCP requires explicit pagination evidence", async () => {
  const result = await checkIsolation(
    {
      request: async (method) => ({
        ok: true,
        value: {
          data:
            method === "mcpServerStatus/list"
              ? []
              : [
                  method === "skills/list"
                    ? { cwd: "/lane", skills: [], errors: [] }
                    : { cwd: "/lane", hooks: [], warnings: [], errors: [] },
                ],
        },
      }),
    },
    "/lane",
  );
  expect(result).toMatchObject({ ok: false, refusal: { reason: "mcp_pagination_invalid" } });
});
const safeServer = { tools: {}, serverInfo: null, resources: [], resourceTemplates: [] };
const invalid = [
  { hooks: [{ cwd: "/lane", hooks: [{ command: secret }], errors: [], warnings: [] }] },
  { hooks: [{ cwd: "/lane", hooks: [], errors: [secret], warnings: [] }] },
  { hooks: [{ cwd: "/lane", hooks: [], errors: [], warnings: [secret] }] },
  { hooks: [{ cwd: `/${secret}`, hooks: [], errors: [], warnings: [] }] },
  { skills: [{ cwd: "/lane", skills: [{ path: secret }], errors: [] }] },
  { skills: [{ cwd: "/lane", skills: [], errors: [secret] }] },
  {
    skills: [
      { cwd: "/lane", skills: [], errors: [] },
      { cwd: "/lane", skills: [], errors: [] },
    ],
  },
  ...[
    { tools: { [secret]: {} } },
    { serverInfo: { name: secret } },
    { toolsError: secret },
    { runtimeStatus: "starting" },
    { runtimeStatus: "connected" },
    { pluginId: secret },
    { resources: [{ uri: secret }] },
    { resourceTemplates: [{ uri: secret }] },
    { tools: null },
    { resources: null },
    { runtimeStatus: {} },
  ].map((server) => ({ mcp: [{ ...safeServer, ...server }] })),
];
test.each(invalid)("discovery minimization preserves isolation refusal %#", async (bad) => {
  const r = contractRedaction([], "/lane");
  const results: Record<string, unknown> = {
    "hooks/list": { data: "hooks" in bad ? bad.hooks : [{ cwd: "/lane", hooks: [], errors: [], warnings: [] }] },
    "skills/list": { data: "skills" in bad ? bad.skills : [{ cwd: "/lane", skills: [], errors: [] }] },
    "mcpServerStatus/list": { data: "mcp" in bad ? bad.mcp : [], nextCursor: null },
  };
  const result = await checkIsolation(
    {
      request: async (method) => {
        if (method === "mcpServerStatus/list") r.expectPage(1);
        const journal = r.line(JSON.stringify({ id: 1, result: results[method] }));
        expect(journal).not.toContain(secret);
        return { ok: true, value: JSON.parse(r.delivery(journal)).result };
      },
    },
    "/lane",
  );
  expect(result.ok).toBe(false);
});

test("summary replay, mismatched ids and bounded cache loss cannot invent discovery evidence", () => {
  const r = contractRedaction([], "/lane");
  r.expectPage(0);
  const line = r.line('{"id":0,"result":{"data":[],"nextCursor":null}}');
  const mismatch = JSON.parse(line);
  mismatch.id = "0";
  expect(r.delivery(JSON.stringify(mismatch))).toContain("contract_discovery_evidence_unavailable");
  expect(JSON.parse(r.delivery(line)).result).toEqual({ data: [], nextCursor: null });
  expect(r.delivery(line)).toContain("contract_discovery_evidence_unavailable");
  expect(contractRedaction([], "/lane").delivery(line)).toContain("contract_discovery_evidence_unavailable");
  let overflow = "";
  for (let id = 0; id < 65; id++) overflow = r.line(JSON.stringify({ id, result: { data: [], nextCursor: null } }));
  expect(r.delivery(overflow)).toContain("contract_discovery_evidence_unavailable");
});

test.each([{ method: "unexpected" }, { error: { code: -1 } }])(
  "discovery minimization cannot repair an invalid RPC envelope %#",
  (extra) => {
    const r = contractRedaction([], "/lane");
    const raw = JSON.stringify({ id: 1, ...extra, result: { data: [], nextCursor: null } });
    expect(decodeEnvelope(raw)).toBeUndefined();
    expect(decodeEnvelope(r.delivery(r.line(raw)))).toBeUndefined();
  },
);
