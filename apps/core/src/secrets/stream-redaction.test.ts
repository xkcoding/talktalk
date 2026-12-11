import { expect, test } from "bun:test";

import { SECRET_CORPUS } from "./corpus.ts";
import { ASSIGNMENT_LABELS } from "./redaction-patterns.ts";
import { MAX_REDACTION_BYTES, Redactor, type SafeResult } from "./redaction.ts";
import { SecretValue } from "./secret-value.ts";
import { StreamRedactor } from "./stream-redaction.ts";

function make(sample?: (typeof SECRET_CORPUS)[number]) {
  const redactor = new Redactor();
  if (sample && "exact" in sample) {
    const value = SecretValue.fromText(sample.secret);
    redactor.register(value);
    value.dispose();
  }
  return { redactor, stream: new StreamRedactor(redactor) };
}
function output(result: SafeResult<string>): string {
  expect(result.ok).toBe(true);
  return result.ok ? result.value : "";
}

test.each(SECRET_CORPUS)("INV-CRED-003 every byte split and logical delta split: $name", (sample) => {
  const bytes = new TextEncoder().encode(sample.text);
  for (let split = 0; split <= bytes.length; split += 1) {
    const { stream, redactor } = make(sample);
    const result =
      output(stream.push(bytes.slice(0, split))) + output(stream.push(bytes.slice(split))) + output(stream.end());
    expect(result.includes(sample.secret)).toBe(false);
    redactor.dispose();
  }
  for (let split = 0; split <= sample.text.length; split += 1) {
    const { stream, redactor } = make(sample);
    const result =
      output(stream.push(sample.text.slice(0, split))) +
      output(stream.push(sample.text.slice(split))) +
      output(stream.end());
    expect(result.includes(sample.secret)).toBe(false);
    redactor.dispose();
  }
});

test("byte-at-a-time multiline private key and exact value cannot escape", () => {
  for (const sample of SECRET_CORPUS) {
    const { stream, redactor } = make(sample);
    let safe = "";
    for (const byte of new TextEncoder().encode(sample.text)) safe += output(stream.push(Uint8Array.of(byte)));
    safe += output(stream.end());
    expect(safe.includes(sample.secret)).toBe(false);
    redactor.dispose();
  }
});

test("every incomplete exact prefix is withheld at EOF, including UTF-8 boundaries", () => {
  const sample = SECRET_CORPUS[14];
  for (let split = 1; split < sample.secret.length; split += 1) {
    const { stream, redactor } = make(sample);
    const prefix = sample.secret.slice(0, split);
    const pushed = stream.push(prefix);
    expect(output(pushed)).toBe("");
    const end = stream.end();
    expect(end.ok ? end.value.includes(prefix) : false).toBe(false);
    redactor.dispose();
  }
});

test.each([
  "sk-synt",
  "Authorization: Bearer partial",
  "Cookie: pending",
  'password="partial value',
  "-----BEGIN PRIVATE KEY-----\npartial",
])("incomplete pattern is never flushed raw", (text) => {
  const { stream } = make();
  expect(output(stream.push(text))).toBe("");
  expect(output(stream.end())).toBe("[redacted]");
});

test("safe output advances before EOF and independent streams never share candidates", () => {
  const a = make();
  const b = make();
  expect(output(a.stream.push("hello world. "))).toBe("hello world. ");
  expect(output(a.stream.push("sk-synthetic"))).toBe("");
  expect(output(b.stream.push("independent output.\n"))).toBe("independent output.\n");
  a.stream.cancel();
  expect(a.stream.end().ok).toBe(false);
  expect(output(b.stream.end())).toBe("");
});

test("malformed UTF-8, incomplete encoding, mixed modes and oversize fail closed", () => {
  const malformed = make().stream;
  expect(malformed.push(Uint8Array.of(0xff))).toEqual({ ok: false, code: "malformed_input" });
  expect(malformed.push("raw").ok).toBe(false);
  const incomplete = make().stream;
  expect(output(incomplete.push(Uint8Array.of(0xe4)))).toBe("");
  expect(incomplete.end()).toEqual({ ok: false, code: "malformed_input" });
  const mixed = make().stream;
  mixed.push("safe ");
  expect(mixed.push(Uint8Array.of(65)).ok).toBe(false);
  const huge = make().stream;
  expect(output(huge.push("Cookie: "))).toBe("");
  expect(huge.push("x".repeat(MAX_REDACTION_BYTES))).toEqual({ ok: false, code: "redaction_limit" });
  expect(huge.end().ok).toBe(false);
});

test("EOF never cuts through a full exact match that ends in a pattern prefix", () => {
  const redactor = new Redactor();
  const secret = SecretValue.fromText("opaque-value-a");
  redactor.register(secret);
  secret.dispose();
  const stream = new StreamRedactor(redactor);
  const safe = output(stream.push("opaque-value-a")) + output(stream.end());
  expect(safe.includes("opaque-value")).toBe(false);
  expect(safe).toBe("[redacted]");
});

test("malformed string delta is refused before emission", () => {
  expect(make().stream.push("text \ud800 bad ")).toEqual({ ok: false, code: "malformed_input" });
});

test.each(SECRET_CORPUS)("unrelated exact lookbehind preserves pattern context: $name", (sample) => {
  const { stream, redactor } = make(sample);
  const unrelated = SecretValue.fromText("unrelated-long-exact-value-for-lookbehind");
  redactor.register(unrelated);
  unrelated.dispose();
  let emitted = "";
  for (const byte of new TextEncoder().encode(sample.text)) emitted += output(stream.push(Uint8Array.of(byte)));
  emitted += output(stream.end());
  expect(emitted.includes(sample.secret)).toBe(false);
  redactor.dispose();
});

test.each([...ASSIGNMENT_LABELS, "DB_PASSWORD", "GITHUB_TOKEN", "SERVICE_API_KEY", "OTHER_KEY"])(
  "review 2: every split of shared label %s",
  (label) => {
    for (const text of [`${label}=synthetic-assigned-value end\n`, `{"${label}":"synthetic-assigned-value"}`]) {
      const bytes = new TextEncoder().encode(text);
      for (let split = 0; split <= bytes.length; split += 1) {
        const { stream } = make();
        const emitted =
          output(stream.push(bytes.slice(0, split))) + output(stream.push(bytes.slice(split))) + output(stream.end());
        expect(emitted.includes("synthetic-assigned-value")).toBe(false);
      }
    }
  },
);

test("review 3: exact values overlapping pattern labels survive every split safely", () => {
  for (const label of ASSIGNMENT_LABELS) {
    for (let length = 1; length < label.length; length += 1) {
      const exact = `x-${label.slice(0, length)}`;
      const text = `x-${label}=synthetic-overlap-value; `;
      for (let split = 0; split <= text.length; split += 1) {
        const { stream, redactor } = make();
        const value = SecretValue.fromText(exact);
        redactor.register(value);
        value.dispose();
        const safe =
          output(stream.push(text.slice(0, split))) + output(stream.push(text.slice(split))) + output(stream.end());
        expect(safe.includes(exact)).toBe(false);
        expect(safe.includes("synthetic-overlap-value")).toBe(false);
        redactor.dispose();
      }
    }
  }
});
