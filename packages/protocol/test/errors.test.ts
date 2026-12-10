import { expect, test } from "bun:test";

import { ERROR_CODES, ErrorSchema, errorFrom, isFatal, normalizeError, type ErrorCode } from "../src/index.ts";

test("error registry", () => {
  const codes: readonly string[] = ERROR_CODES;
  expect(codes.toSorted()).toEqual(
    [
      "hello_required",
      "unauthorized",
      "protocol_mismatch",
      "frame_too_large",
      "malformed_frame",
      "unknown_message_type",
      "unavailable",
      "unknown_command",
      "invalid_args",
      "not_found",
      "invalid_transition",
      "precondition_failed",
      "stale_origin",
      "gate_refused",
      "not_permitted",
      "conflict",
      "read_only",
      "internal",
      "stale_generation",
      "lane_mismatch",
      "stale_epoch",
      "timeout",
      "lane_closed",
    ].toSorted(),
  );
});

test("retryable is true exactly for unavailable, read_only, timeout", () => {
  const retryable = ERROR_CODES.filter((code) => errorFrom(code, "x").retryable);
  expect(retryable).toEqual(["unavailable", "read_only", "timeout"]);
});

test("fatal codes end the connection", () => {
  expect(ERROR_CODES.filter(isFatal)).toEqual([
    "hello_required",
    "unauthorized",
    "protocol_mismatch",
    "frame_too_large",
    "malformed_frame",
  ]);
});

test.each([
  ["gate_refused", "credential_unavailable"],
  ["invalid_transition", "done_requires_merge"],
  ["precondition_failed", "stale_candidate"],
  ["invalid_args", "kind_not_available"],
] as const)("registered detail reason %s/%s", (code, reason) => {
  expect(errorFrom(code, "x", { details: { reason } }).details).toEqual({ reason });
});

test("an unregistered detail reason is a programming error", () => {
  const code: ErrorCode = "not_found";
  // Untyped call: the types already forbid this; the runtime check guards untyped callers.
  expect(() => Reflect.apply(errorFrom, undefined, [code, "x", { details: { reason: "nope" } }])).toThrow(TypeError);
});

test("no secrets in messages or details", () => {
  const error = errorFrom("internal", "keychain write of s3cr3t-value failed", {
    details: { echo: "got s3cr3t-value", nested: ["s3cr3t-value"] },
    secrets: ["s3cr3t-value"],
  });
  expect(JSON.stringify(error)).not.toContain("s3cr3t-value");
  expect(error.message).toBe("keychain write of [redacted] failed");
  expect(error.details).toEqual({ echo: "got [redacted]", nested: ["[redacted]"] });
});

test("unknown error code from a newer peer surfaces as internal", () => {
  const decoded = ErrorSchema.decode({ code: "brand_new", message: "m", retryable: true, details: { a: 1 } });
  expect(decoded.ok).toBe(true);
  if (!decoded.ok) return;
  expect(normalizeError(decoded.value)).toEqual({
    code: "internal",
    message: "m",
    retryable: false,
    details: { a: 1, originalCode: "brand_new" },
  });
});

test("known codes keep the registry's retryability", () => {
  expect(normalizeError({ code: "timeout", message: "m", retryable: false })).toEqual({
    code: "timeout",
    message: "m",
    retryable: true,
  });
});
