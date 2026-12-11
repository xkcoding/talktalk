import { expect, test } from "bun:test";

import { BENIGN_CORPUS, BENIGN_FRAME_CORPUS, SECRET_CORPUS } from "./corpus.ts";
import { MAX_REDACTION_BYTES, REDACTED, Redactor } from "./redaction.ts";
import { SecretValue } from "./secret-value.ts";

function exact(redactor: Redactor, text: string) {
  const value = SecretValue.fromText(text);
  try {
    return redactor.register(value);
  } finally {
    value.dispose();
  }
}

test.each(SECRET_CORPUS)("INV-CRED-003 declared corpus $name is redacted idempotently", (sample) => {
  const r = new Redactor();
  if ("exact" in sample) exact(r, sample.secret);
  const safe = r.text(sample.text);
  expect(safe.includes(sample.secret)).toBe(false);
  expect(safe.includes(REDACTED)).toBe(true);
  expect(r.text(safe)).toBe(safe);
  r.dispose();
});

test.each(BENIGN_CORPUS)("benign control remains intact: %s", (text) => {
  expect(new Redactor().text(text)).toBe(text);
});

test("overlapping exact values, rotations and short values are retained until released", () => {
  const r = new Redactor();
  const release = exact(r, "abcde");
  exact(r, "cdefg");
  exact(r, "xy");
  expect(r.text("abcdefg xy")).toBe(`${REDACTED} ${REDACTED}`);
  release();
  expect(r.text("abcde cdefg")).toBe(`abcde ${REDACTED}`);
  exact(r, "redacted");
  expect(r.text(`${REDACTED} redacted`)).toBe(`${REDACTED} ${REDACTED}`);
  expect(() => SecretValue.fromText("")).toThrow("invalid_secret_size");
  r.dispose();
});

test("nested content and unsafe keys are sanitized; routing identities and key collisions refuse", () => {
  const r = new Redactor();
  exact(r, "synthetic-marker");
  const safe = r.data({
    type: "output",
    payload: [{ "synthetic-marker": "hello synthetic-marker" }],
    password: "unrecognized-value",
  });
  expect(safe).toEqual({
    ok: true,
    value: { type: "output", payload: [{ [REDACTED]: `hello ${REDACTED}` }], password: REDACTED },
  });
  expect(r.data({ taskId: "synthetic-marker" })).toEqual({ ok: false, code: "unsafe_identity" });
  expect(r.data({ "synthetic-marker": 1, [REDACTED]: 2 })).toEqual({ ok: false, code: "unsafe_identity" });
  expect(r.data({ "synthetic-marker": "value" }, new Set(["synthetic-marker"]))).toEqual({
    ok: false,
    code: "unsafe_identity",
  });
  r.dispose();
});

test("malformed objects, getters, cycles and oversized frames fail closed", () => {
  const r = new Redactor();
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const input of [
    cycle,
    new Error("synthetic-only"),
    undefined,
    {
      get value() {
        throw new Error("raw-error");
      },
    },
  ])
    expect(r.data(input)).toEqual({ ok: false, code: "malformed_input" });
  expect(r.data("x".repeat(MAX_REDACTION_BYTES + 1))).toEqual({ ok: false, code: "redaction_limit" });
  expect(() => JSON.stringify(r)).toThrow("redactor_serialization_forbidden");
});

test.each([
  "DB_PASSWORD=synthetic-tail",
  "GITHUB_TOKEN=synthetic-tail",
  "APP_SECRET=synthetic-tail",
  "OPENAI_API_KEY=synthetic-tail",
  "CUSTOM_KEY=synthetic-tail",
  '{"password":"synthetic-tail"}',
  "Authorization: Token synthetic-tail",
  "Authorization: Custom synthetic-tail",
  'password="abc synthetic-tail',
  "password='ab\\'cd synthetic-tail'",
  String.raw`password=\"ab\\\"cd synthetic-tail\"`,
  String.raw`{\"password\":\"abc synthetic-tail\"}`,
])("review 1: assignment and header variants never leave a tail", (text) => {
  const r = new Redactor();
  const safe = r.text(text);
  expect(safe.includes("synthetic-tail")).toBe(false);
  expect(r.text(safe)).toBe(safe);
});

test.each(["authToken", "dbPassword", "sessionToken", "privateKey", "auth-token", "db-password", "private-key"])(
  "round 2: data masks credential key %s",
  (key) => {
    const r = new Redactor();
    expect(r.data({ [key]: "synthetic-r2-value" })).toEqual({ ok: true, value: { [key]: REDACTED } });
  },
);

test.each(BENIGN_FRAME_CORPUS)("routing and benign key fields pass unchanged", (frame) => {
  expect(new Redactor().data(frame)).toEqual({ ok: true, value: frame });
});

test.each(["apiKey", "privateKey", "secretKey", "accessKey", "signingKey", "API_KEY", "X_KEY"])(
  "explicit secret key %s stays redacted in text and data",
  (key) => {
    const r = new Redactor();
    expect(r.data({ [key]: "synthetic-key-value" })).toEqual({ ok: true, value: { [key]: REDACTED } });
    expect(r.text(`${key}=synthetic-key-value`)).toBe(`${key}=${REDACTED}`);
    r.dispose();
  },
);
