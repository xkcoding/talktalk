import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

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
      layers: null,
    },
  };
}

test("C7 keeps only provider field names and verdict for custom OpenAI Responses", async () => {
  const h = await realBridgeFixture();
  try {
    const received = Promise.withResolvers<string>();
    h.connection.subscribe(
      (line) => received.resolve(line),
      () => {},
    );
    h.emit(config());
    const reply = JSON.parse(await received.promise);
    const journal = readFileSync(path.join(h.layout.profile.controlDir, "journal.ndjson"), "utf8");
    expect(journal).not.toContain(marker);
    expect(journal).not.toContain("custom");
    expect(journal).toContain("requires_openai_auth");
    expect(reply).toEqual({ id, result: { accepted: true, fields: ["model_provider", ...Object.keys(provider)] } });
  } finally {
    await h.close();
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

test("errors, malformed, layer-bearing and misrouted config responses expose no values", () => {
  for (const frame of [
    { id, error: { code: -1, message: marker } },
    { ...config(), id: 5 },
    { ...config(), method: "other" },
    { id, result: { ...config().result, layers: [marker] } },
    config({}, { chatgpt_base_url: "https://other.invalid/" }),
    config({}, { openai_base_url: "https://chatgpt.com/" }),
    config({}, { model_provider: "missing" }),
  ]) {
    const line = contractRedaction([]).line(JSON.stringify(frame));
    expect(line).not.toContain(marker);
    expect(JSON.parse(line).result?.accepted).not.toBe(true);
  }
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
