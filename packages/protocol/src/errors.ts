// The error model (design.md D16, spec "Error model"): 23 codes, retryability fixed per code,
// registered `details.reason` slugs, and redaction of secret values from messages and details.
import { isPlainObject, s, type Infer, type Json } from "./schema.ts";

export const ERROR_CODES = [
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
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Codes that end the connection (sent as a fatal `error` frame, then close). */
export const FATAL_CODES = [
  "hello_required",
  "unauthorized",
  "protocol_mismatch",
  "frame_too_large",
  "malformed_frame",
] as const satisfies readonly ErrorCode[];

const RETRYABLE: ReadonlySet<ErrorCode> = new Set(["unavailable", "read_only", "timeout"]);

export const DETAIL_REASONS = {
  gate_refused: [
    "change_invalid",
    "change_uncommitted",
    "instance_not_ready",
    "active_lane_exists",
    "template_missing",
    "credential_unavailable",
  ],
  invalid_transition: ["not_cancellable", "done_requires_merge"],
  precondition_failed: ["stale_candidate", "checklist_incomplete", "not_terminal", "session_ended", "repo_busy"],
  invalid_args: ["path_outside_worktree", "kind_not_available"],
} as const satisfies Partial<Record<ErrorCode, readonly string[]>>;
type ReasonCodes = keyof typeof DETAIL_REASONS;
export type DetailReason<C extends ErrorCode> = C extends ReasonCodes ? (typeof DETAIL_REASONS)[C][number] : never;

export interface ProtocolError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly details?: Json;
}

export function isErrorCode(value: string): value is ErrorCode {
  return ERROR_CODES.some((code) => code === value);
}

export const isRetryable = (code: ErrorCode): boolean => RETRYABLE.has(code);
export const isFatal = (code: ErrorCode): boolean => FATAL_CODES.some((fatal) => fatal === code);

function registeredReasons(code: ErrorCode): readonly string[] {
  for (const [key, reasons] of Object.entries(DETAIL_REASONS)) if (key === code) return reasons;
  return [];
}

const REDACTED = "[redacted]";

function redactText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret.length > 0) out = out.replaceAll(secret, REDACTED);
  return out;
}

function redactDeep(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, secrets));
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item, secrets)]));
  }
  return value;
}

export interface ErrorOptions<C extends ErrorCode> {
  readonly details?: Json & { readonly reason?: DetailReason<C> };
  /** Values of secret-typed fields involved in the failure; replaced by `[redacted]`. */
  readonly secrets?: readonly string[];
}

/**
 * Build an error with the registry's retryability. A `details.reason` that is not registered for
 * `code` is a programming error and throws.
 */
export function errorFrom<C extends ErrorCode>(code: C, message: string, options: ErrorOptions<C> = {}): ProtocolError {
  const secrets = options.secrets ?? [];
  const reason = options.details?.reason;
  if (reason !== undefined && !registeredReasons(code).includes(reason)) {
    throw new TypeError(`details.reason "${reason}" is not registered for ${code}`);
  }
  const base = { code, message: redactText(message, secrets), retryable: isRetryable(code) };
  if (options.details === undefined) return base;
  const details = redactDeep(options.details, secrets);
  return isPlainObject(details) ? { ...base, details } : base;
}

export const ErrorSchema = s.object({
  code: s.string({ min: 1, max: 64, pattern: /^[a-z][a-z_]*$/ }),
  message: s.string({ max: 4000 }),
  retryable: s.boolean(),
  details: s.optional(s.refine(s.unknown(), (value) => (isPlainObject(value) ? undefined : "expected an object"))),
});
export type WireError = Infer<typeof ErrorSchema>;

/**
 * A decoded wire error as the client surfaces it: a code from a newer peer that this registry does
 * not know becomes `internal` with the original code in `details.originalCode`; retryability always
 * comes from the registry.
 */
export function normalizeError(error: WireError): ProtocolError {
  const details = isPlainObject(error.details) ? error.details : undefined;
  if (!isErrorCode(error.code)) {
    return {
      code: "internal",
      message: error.message,
      retryable: false,
      details: { ...details, originalCode: error.code },
    };
  }
  const base = { code: error.code, message: error.message, retryable: isRetryable(error.code) };
  return details === undefined ? base : { ...base, details };
}
