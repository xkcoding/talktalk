import { expect, test } from "bun:test";

import { BENIGN_CORPUS, SECRET_CORPUS } from "./corpus.ts";
import { entitlementFixture } from "./entitlement-fixture.ts";
import { prepareLaneSecrets } from "./injection.ts";
import { MAX_REDACTION_BYTES, Redactor } from "./redaction.ts";
import { SecretValue } from "./secret-value.ts";
import { SecretSafeSinks, SINK_FAMILIES, type SafeSinkRecord } from "./sinks.ts";

function fixture() {
  const records: SafeSinkRecord[] = [];
  const redactor = new Redactor();
  for (const sample of SECRET_CORPUS)
    if ("exact" in sample) {
      const value = SecretValue.fromText(sample.secret);
      redactor.register(value);
      value.dispose();
    }
  const sinks = new SecretSafeSinks(redactor, (record) => {
    records.push(record);
  });
  return { records, redactor, sinks };
}
function noCanaries(records: SafeSinkRecord[]): boolean {
  const encoded = JSON.stringify(records);
  return SECRET_CORPUS.every((sample) => !encoded.includes(sample.secret));
}

test.each(SINK_FAMILIES)("INV-CRED-001 canaries are removed before the %s sink", (family) => {
  const f = fixture();
  for (const sample of SECRET_CORPUS) {
    expect(f.sinks.text(family, sample.text).ok).toBe(true);
    expect(f.sinks.frame(family, new TextEncoder().encode(JSON.stringify({ detail: [sample.text] }))).ok).toBe(true);
  }
  expect(f.records).toHaveLength(SECRET_CORPUS.length * 2);
  expect(noCanaries(f.records)).toBe(true);
  f.sinks.dispose();
  f.redactor.dispose();
});

test("declared benign controls pass unchanged through every sink family", () => {
  const f = fixture();
  for (const family of SINK_FAMILIES)
    for (const text of BENIGN_CORPUS) {
      expect(f.sinks.text(family, text).ok).toBe(true);
      expect(f.records.at(-1)?.value).toBe(text);
    }
  f.sinks.dispose();
  f.redactor.dispose();
});

test.each(["stdout", "stderr", "message"] as const)(
  "logical %s stream handles every canary one byte at a time",
  (family) => {
    const f = fixture();
    for (const sample of SECRET_CORPUS) {
      for (const byte of new TextEncoder().encode(sample.text))
        expect(f.sinks.stream(sample.name, family, Uint8Array.of(byte)).ok).toBe(true);
      expect(f.sinks.end(sample.name).ok).toBe(true);
    }
    expect(noCanaries(f.records)).toBe(true);
    // Also inspect concatenated output, so fragment-by-fragment checks cannot hide a split leak.
    const joined = f.records
      .map((record) => {
        expect(typeof record.value).toBe("string");
        return typeof record.value === "string" ? record.value : "";
      })
      .join("");
    for (const sample of SECRET_CORPUS) expect(joined.includes(sample.secret)).toBe(false);
    f.sinks.dispose();
    f.redactor.dispose();
  },
);

test("malformed, unsafe identity, cancelled and failed scanner paths emit no raw diagnostic", () => {
  const f = fixture();
  expect(f.sinks.frame("journal", new TextEncoder().encode('{"raw":"opaque-synthetic-sentinel')).ok).toBe(false);
  expect(f.sinks.data("ordinary-wire", { taskId: "opaque-synthetic-sentinel" }).ok).toBe(false);
  f.sinks.stream("cancelled", "stderr", "Authorization: Bearer partial");
  f.sinks.cancel("cancelled");
  expect(f.sinks.end("cancelled").ok).toBe(false);
  expect(f.sinks.stream("broken", "stdout", Uint8Array.of(0xff)).ok).toBe(false);
  expect(f.sinks.stream("broken", "stdout", "raw").ok).toBe(false);
  expect(f.records).toEqual([]);
  f.sinks.dispose();
  f.redactor.dispose();
});

test.each(["file", "argv", "log", "ordinary-wire"] as const)(
  "negative control: raw %s canary fails the safety assertion",
  (family) => {
    expect(() => expect(noCanaries([{ family, value: SECRET_CORPUS[15].secret }])).toBe(true)).toThrow();
  },
);

const assertNoForeignReads = (events: readonly string[]) => expect(events.includes("foreign-login-read")).toBe(false);

test("INV-CRED-002 foreign-service reads never reach storage; forbidden-access control is detected", () => {
  const f = entitlementFixture();
  const binding = f.request.bindings[0];
  if (!binding) throw new Error("missing_fixture");
  const foreign = { ...binding.ref };
  Reflect.set(foreign, "service", "other-application-login");
  expect(f.keychain.read(foreign, { kind: "lane", request: f.request }).ok).toBe(false);
  expect(f.backend.calls).toHaveLength(0);
  assertNoForeignReads([]);
  expect(() => assertNoForeignReads(["foreign-login-read"])).toThrow();
  // No foreign filesystem or native login read is actually attempted by this negative control.
  f.backend.dispose();
});

test("revoked and verification requests never read or inject and expose only safe results", () => {
  const f = entitlementFixture();
  const redactor = new Redactor();
  for (const purpose of ["agent", "verification"] as const) {
    const result = prepareLaneSecrets(
      { ...f.request, purpose },
      {
        keychain: f.keychain,
        redactor,
        fence: () => ({ ...f.entitlement, state: "revoked" }),
        notify: () => {},
      },
    );
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result).includes("opaque-synthetic")).toBe(false);
  }
  expect(f.backend.calls).toHaveLength(0);
  f.backend.dispose();
  redactor.dispose();
});

test("corpus metrics are explicit and use synthetic cases as the denominator", () => {
  const pattern = SECRET_CORPUS.filter((sample) => !("exact" in sample)).length;
  const bytes = SECRET_CORPUS.reduce((count, sample) => count + Buffer.byteLength(sample.text) + 1, 0);
  const deltas = SECRET_CORPUS.reduce((count, sample) => count + sample.text.length + 1, 0);
  const f = fixture();
  const falseNegatives = SECRET_CORPUS.filter((sample) => f.redactor.text(sample.text).includes(sample.secret)).length;
  const falsePositives = BENIGN_CORPUS.filter((text) => f.redactor.text(text) !== text).length;
  expect(falseNegatives).toBe(0);
  expect(falsePositives).toBe(0);
  f.sinks.dispose();
  f.redactor.dispose();
  expect(pattern).toBe(14);
  expect(SECRET_CORPUS.length - pattern).toBe(2);
  console.log(
    JSON.stringify({
      corpus: "credentials-v1",
      patternCases: pattern,
      exactCases: 2,
      benignCases: BENIGN_CORPUS.length,
      byteSplitPositions: bytes,
      deltaSplitPositions: deltas,
      sinkFamilies: SINK_FAMILIES.length,
      secretSinkCases: SINK_FAMILIES.length * SECRET_CORPUS.length * 2,
      falseNegatives,
      falsePositives,
    }),
  );
});

test.each(["end", "cancel"] as const)("review 6: %s releases active stream slots", (finish) => {
  const f = fixture();
  for (let i = 0; i < 128; i += 1) {
    const id = `sequential-${i}`;
    expect(f.sinks.stream(id, "stdout", "safe output.\n").ok).toBe(true);
    if (finish === "end") expect(f.sinks.end(id).ok).toBe(true);
    else f.sinks.cancel(id);
  }
  f.sinks.dispose();
  f.redactor.dispose();
});

test("review 6: sink propagates size notice and continues without raw tail", () => {
  const f = fixture();
  const result = f.sinks.stream("large", "stdout", "Cookie: " + "x".repeat(MAX_REDACTION_BYTES));
  expect(result).toEqual({ ok: true, value: undefined, notice: "redaction_limit" });
  expect(f.sinks.stream("large", "stdout", "hidden-tail\nsafe continuation.\n").ok).toBe(true);
  expect(f.sinks.end("large").ok).toBe(true);
  const safe = JSON.stringify(f.records);
  expect(safe.includes("hidden-tail")).toBe(false);
  expect(safe.includes("safe continuation.")).toBe(true);
  f.sinks.dispose();
  f.redactor.dispose();
});
