import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { realBridgeFixture } from "./real-host-fixture.test.ts";
import { contractRedaction } from "./real-host-redaction.ts";
import { reportedThread, reportedSettings, settingsLifecycle } from "./settings-fixture.test.ts";

const method = "thread/settings/updated";
const config = { id: "contract:provider", result: { config: { model_provider: "openai" } } };
const sandboxPolicy = { type: "externalSandbox", networkAccess: "restricted" };
const threadSettings = { ...reportedSettings, sandboxPolicy };
const threadId = "private-thread-id";
const params = { threadId, threadSettings };

async function verifier() {
  const { gate } = await settingsLifecycle();
  await gate.beforeThread();
  await gate.afterThread(threadId, { ...reportedThread, modelProvider: true });
  gate.expectTurn(threadId);
  return gate;
}

test("C7 journals only verified settings flags and delivers the matching snapshot once", async () => {
  const h = await realBridgeFixture();
  try {
    const gate = await verifier();
    const next = Promise.withResolvers<string>();
    h.connection.subscribe(
      (line) => {
        if (line.includes(method)) next.resolve(line);
      },
      () => {},
      (input) => gate.settingsChecks(input),
    );
    h.emit(config);
    h.emit({ method, params });
    const live = JSON.parse(await next.promise);
    const journal = readFileSync(path.join(h.layout.profile.controlDir, "journal.ndjson"), "utf8");
    expect(journal).not.toContain(threadId);
    expect(journal).not.toContain("openai");
    expect(journal).not.toContain("externalSandbox");
    expect(journal).toContain("contractSettings");
    expect(live.params.threadSettings.modelProvider).toBe(true);
    expect(await gate.observe({ kind: "notification", method, params: live.params })).toBe(false);
  } finally {
    await h.close();
  }
});

test.each([
  { threadId: "wrong" },
  { threadSettings: { ...threadSettings, modelProvider: "unapproved" } },
  { threadSettings: { ...threadSettings, unknown: "unapproved" } },
  { threadSettings: { ...threadSettings, sandboxPolicy: { ...sandboxPolicy, writableRoots: ["/outside"] } } },
  { threadSettings: { ...threadSettings, collaborationMode: { developer_instructions: "unapproved" } } },
  { contractSettings: { shape: true } },
])("invalid settings produce only fixed match flags and stop the live gate %j", async (change) => {
  const gate = await verifier();
  const r = contractRedaction([]);
  r.line(JSON.stringify(config));
  r.settingsVerifier((input) => gate.settingsChecks(input));
  const journal = r.line(JSON.stringify({ method, params: { ...params, ...change } }));
  const flags = JSON.parse(journal).params.contractSettings;
  expect(Object.values(flags).every((v) => typeof v === "boolean")).toBe(true);
  expect(Object.values(flags)).toContain(false);
  expect(journal).toEqual(JSON.stringify({ method, params: { contractSettings: flags } }));
  expect(journal).not.toContain("unapproved");
  expect(journal).not.toContain("unknown");
  expect(await gate.observe({ kind: "notification", method, params: JSON.parse(r.delivery(journal)).params })).toBe(
    true,
  );
});

test.each([
  { emittedAtMs: "123" },
  { emittedAtMs: -1 },
  { emittedAtMs: 0.5 },
  { emittedAtMs: Number.MAX_SAFE_INTEGER + 1 },
  { emittedAtMs: null },
  { emittedAtMs: 123, extra: true },
])("malformed timestamps and unknown envelope fields fail closed %j", async (extra) => {
  const gate = await verifier();
  const r = contractRedaction([]);
  r.line(JSON.stringify(config));
  r.settingsVerifier((input) => gate.settingsChecks(input));
  const journal = r.line(JSON.stringify({ method, params, ...extra }));
  expect(JSON.parse(journal).params.contractSettings).toEqual({ shape: false });
  expect(await gate.observe({ kind: "notification", method, params: JSON.parse(r.delivery(journal)).params })).toBe(
    true,
  );
});

test("unbound, forged or replayed match flags cannot grant permission", async () => {
  const gate = await verifier();
  const r = contractRedaction([]);
  r.line(JSON.stringify(config));
  const raw = JSON.stringify({ method, params });
  expect(r.line(raw)).not.toContain(threadId);
  r.settingsVerifier((input) => gate.settingsChecks(input));
  const projected = r.line(raw);
  const flags = JSON.parse(projected).params.contractSettings;
  expect(Object.values(flags)).toHaveLength(17);
  expect(Object.values(flags).every((flag) => flag === true)).toBe(true);
  expect(r.delivery(projected)).toContain(threadId);
  expect(r.delivery(projected)).not.toContain(threadId);
  expect(r.line(projected)).toContain("false");
});
