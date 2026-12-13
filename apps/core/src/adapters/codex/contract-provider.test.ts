import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { ContractProviderProbe } from "./contract-provider.ts";
import { realBridgeFixture } from "./real-host-fixture.test.ts";
import { contractRedaction } from "./real-host-redaction.ts";

const id = "contract:provider";
const marker = "synthetic-private-value";
const provider = { name: "OpenAI", requires_openai_auth: true, wire_api: "responses", supports_websockets: true };
function config(patch: object = {}, extra: object = {}) {
  return {
    id,
    result: {
      config: {
        model_provider: "custom",
        model_providers: { custom: { ...provider, ...patch }, unused: { name: marker } },
        developer_instructions: marker,
        ...extra,
      },
      origins: { [marker]: marker },
    },
  };
}

test("C7 accepts config/read with omitted layers and keeps only provider field names and verdict", async () => {
  const h = await realBridgeFixture();
  try {
    const received = Promise.withResolvers<string>();
    h.connection.subscribe(
      (line) => received.resolve(line),
      () => {},
    );
    h.emit(config());
    const reply = JSON.parse(await received.promise);
    expect(reply).toEqual({ id, result: { accepted: true, fields: ["model_provider", ...Object.keys(provider)] } });
    const journal = readFileSync(path.join(h.layout.profile.controlDir, "journal.ndjson"), "utf8");
    expect(journal).not.toContain(marker);
    expect(journal).not.toContain("custom");
    expect(journal).toContain("requires_openai_auth");
  } finally {
    await h.close();
  }
});

test("config/read also accepts explicit null layers", () => {
  const line = contractRedaction([]).line(JSON.stringify({ id, result: { ...config().result, layers: null } }));
  expect(JSON.parse(line).result.accepted).toBe(true);
  expect(line).not.toContain(marker);
});

test("config/read rejects non-empty layers, empty arrays and other non-null values without journaling them", () => {
  for (const layers of [[{ config: { token: marker } }], [], {}, false, 0, ""]) {
    const line = contractRedaction([]).line(JSON.stringify({ id, result: { ...config().result, layers } }));
    expect(JSON.parse(line)).toEqual({ id, result: { accepted: false, fields: [] } });
  }
});

test.each([
  { name: marker },
  { name: undefined },
  { name: "openai" },
  { base_url: "https://chatgpt.com/" },
  { base_url: "https://unapproved.invalid/" + marker },
  { requires_openai_auth: false },
  { auth: { command: marker } },
  { env_key: marker },
  { gateway_oauth: { issuer: marker } },
  { model_catalog_url: "https://chatgpt.com.evil.invalid/" },
  { usage_url: "https://chatgpt.com:10080/" },
  { http_headers: { Authorization: marker } },
])("rejects unsafe effective provider without journaling configuration", (patch) => {
  const text = contractRedaction([]).line(JSON.stringify(config(patch)));
  expect(JSON.parse(text).result.accepted).toBe(false);
  expect(text).not.toContain(marker);
});

test("errors, malformed and misrouted config responses expose no values", () => {
  for (const frame of [
    { id, error: { code: -1, message: marker } },
    { ...config(), id: 5 },
    { ...config(), method: "other" },
    config({}, { chatgpt_base_url: "https://other.invalid/" }),
    config({}, { openai_base_url: "https://chatgpt.com/" }),
    config({}, { model_provider: "missing" }),
  ]) {
    const line = contractRedaction([]).line(JSON.stringify(frame));
    expect(line).not.toContain(marker);
    expect(JSON.parse(line).result?.accepted).not.toBe(true);
  }
});

test("config model_provider must be present even when null selects the default", () => {
  const r = contractRedaction([]);
  const project = (model_provider: string | null | undefined) =>
    JSON.parse(r.line(JSON.stringify(config({}, { model_provider })))).result.accepted;
  expect(project(null)).toBe(true);
  expect(project(undefined)).toBe(false);
});

test("null accounts and missing or null thread provider proof still stop the contract", () => {
  const probe = new ContractProviderProbe();
  const consume = (result: object) => probe.consume({ kind: "response", id: 1, result });
  expect(() => consume({ account: null })).toThrow("contract_auth_refused");
  expect(() => consume({ account: {} })).toThrow("contract_auth_refused");
  for (const result of [
    { thread: { modelProvider: true } },
    { thread: { modelProvider: true }, modelProvider: null },
    { thread: {}, modelProvider: true },
    { thread: { modelProvider: null }, modelProvider: true },
  ])
    expect(() => consume(result)).toThrow("contract_provider_drift");
});

test("thread journal binds provider to the observed selection and omits instruction paths", () => {
  const r = contractRedaction([]);
  r.line(JSON.stringify(config()));
  for (const modelProvider of ["custom", marker]) {
    const result = { thread: { id: "thread", modelProvider }, modelProvider, instructionSources: [marker] };
    const text = r.line(JSON.stringify({ id: 2, result }));
    expect(text).not.toContain(marker);
    expect(text).not.toContain("custom");
    expect(JSON.parse(text).result).toMatchObject({
      modelProvider: modelProvider === "custom",
      instructionSourceCount: 1,
    });
  }
});
