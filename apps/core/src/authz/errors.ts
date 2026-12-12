// Typed authz errors and their protocol error codes (C0 error model).
import type { ErrorCode } from "@talktalk/protocol";

export type AuthzErrorCode =
  | "not_owner"
  | "no_mandate"
  | "stale_mandate"
  | "mandate_bounds"
  | "not_grantable"
  | "template_invalid"
  | "interpreter_in_prefix_allowlist"
  | "prefix_not_vetted"
  | "credential_confirmation_required"
  | "stale_template";

export interface AuthzError {
  readonly code: AuthzErrorCode;
  readonly message: string;
  /** The offending field (`budget.maxFixRounds`, `scope.prefixAllowlist[2]`, …). */
  readonly field?: string;
}

const PROTOCOL_CODES: Readonly<Record<AuthzErrorCode, ErrorCode>> = {
  not_owner: "not_permitted",
  no_mandate: "not_found",
  stale_mandate: "conflict",
  mandate_bounds: "invalid_args",
  not_grantable: "not_permitted",
  template_invalid: "invalid_args",
  interpreter_in_prefix_allowlist: "invalid_args",
  prefix_not_vetted: "invalid_args",
  credential_confirmation_required: "not_permitted",
  stale_template: "conflict",
};

/** The protocol error code a caller reports for `error`. */
export const protocolCode = (error: AuthzError): ErrorCode => PROTOCOL_CODES[error.code];
