import { isIdOf, type CredentialId } from "../../../../packages/protocol/src/ids.ts";
import type { LaneSecretRequest } from "./entitlement.ts";
import { SecretValue } from "./secret-value.ts";

export const KEYCHAIN_SERVICE = "dev.talktalk.credentials";
export interface CredentialRef {
  readonly credentialId: CredentialId;
  readonly service: typeof KEYCHAIN_SERVICE;
  readonly account: CredentialId;
}
export const credentialRef = (credentialId: CredentialId): CredentialRef =>
  Object.freeze({ credentialId, service: KEYCHAIN_SERVICE, account: credentialId });

export type Failure = "not_set" | "keychain_denied" | "uncertain" | "unavailable" | "conflict" | "not_permitted";
export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: Failure };
export const failure = (reason: Failure): Result<never> => ({ ok: false, reason });
export const success = <T>(value: T): Result<T> => ({ ok: true, value });
export type Operation = "create" | "replace" | "read" | "remove" | "reconcile";
/** Trusted integration: owner confirmation for CRUD, or current entitlement for reads only. */
export interface OwnerConfirmation {
  readonly kind: "owner";
  readonly confirmationId: string;
}
export type ReadContext = OwnerConfirmation | { readonly kind: "lane"; readonly request: LaneSecretRequest };
/** Context identifies the request; the trusted authorizer must check its CURRENT authority. */
export type Authorize = (operation: Operation, ref: CredentialRef, context?: ReadContext) => boolean;

function freezeContext(context: ReadContext): ReadContext {
  if (context.kind === "owner") {
    if (typeof context.confirmationId !== "string" || !context.confirmationId.trim())
      throw new Error("missing_confirmation");
    return Object.freeze({ ...context });
  }
  if (context.kind !== "lane") throw new Error("invalid_context");
  return Object.freeze({
    kind: "lane",
    request: Object.freeze({
      ...context.request,
      bindings: Object.freeze(
        context.request.bindings.map(({ ref, envName }) => Object.freeze({ ref: Object.freeze({ ...ref }), envName })),
      ),
    }),
  });
}

export interface KeychainBackend {
  create(ref: CredentialRef, value: SecretValue): Result<void>;
  replace(ref: CredentialRef, value: SecretValue): Result<void>;
  read(ref: CredentialRef): Result<SecretValue>;
  remove(ref: CredentialRef): Result<void>;
  exists(ref: CredentialRef): Result<boolean>;
}
export interface KeychainPort {
  create(ref: CredentialRef, value: SecretValue, context: OwnerConfirmation): Result<void>;
  replace(ref: CredentialRef, value: SecretValue, context: OwnerConfirmation): Result<void>;
  remove(ref: CredentialRef, context: OwnerConfirmation): Result<void>;
  read(ref: CredentialRef, context: ReadContext): Result<SecretValue>;
  reconcile(ref: CredentialRef): Result<"present" | "absent">;
}

function validRef(ref: CredentialRef): boolean {
  return ref.service === KEYCHAIN_SERVICE && isIdOf("cred", ref.credentialId) && ref.account === ref.credentialId;
}

/** No fallback backend: tests must inject a fake, production explicitly supplies the lazy FFI. */
export class ScopedKeychain implements KeychainPort {
  private readonly backend: KeychainBackend;
  private readonly authorize: Authorize;

  constructor(backend: KeychainBackend, authorize: Authorize) {
    this.backend = backend;
    this.authorize = authorize;
  }

  #run<T>(
    operation: Operation,
    ref: CredentialRef,
    action: (stable: CredentialRef) => Result<T>,
    context?: ReadContext,
  ): Result<T> {
    // Copy before asking the gate; a mutable caller object cannot change the native lookup later.
    const stable = Object.freeze({ ...ref });
    const writing = operation === "create" || operation === "replace" || operation === "remove";
    try {
      if (writing && context?.kind !== "owner") return failure("not_permitted");
      if (operation === "read" && !context) return failure("not_permitted");
      const access = context ? freezeContext(context) : undefined;
      if (!validRef(stable) || !this.authorize(operation, stable, access)) return failure("not_permitted");
    } catch {
      return failure("not_permitted");
    }
    try {
      return action(stable);
    } catch {
      // Native/adapter exceptions may carry secrets. No exception data crosses this boundary.
      return failure(writing ? "uncertain" : "unavailable");
    }
  }

  create(ref: CredentialRef, value: SecretValue, context: OwnerConfirmation): Result<void> {
    return this.#run("create", ref, (stable) => this.backend.create(stable, value), context);
  }
  replace(ref: CredentialRef, value: SecretValue, context: OwnerConfirmation): Result<void> {
    return this.#run("replace", ref, (stable) => this.backend.replace(stable, value), context);
  }
  read(ref: CredentialRef, context: ReadContext): Result<SecretValue> {
    return this.#run("read", ref, (stable) => this.backend.read(stable), context);
  }
  remove(ref: CredentialRef, context: OwnerConfirmation): Result<void> {
    return this.#run("remove", ref, (stable) => this.backend.remove(stable), context);
  }
  reconcile(ref: CredentialRef): Result<"present" | "absent"> {
    return this.#run("reconcile", ref, (stable) => {
      const result = this.backend.exists(stable);
      return result.ok ? success(result.value ? "present" : "absent") : result;
    });
  }
}

/** Storage success is deliberately not provider validity. No implicit network validation. */
export function credentialStatus(result: Result<unknown>): {
  state: "not_set" | "checking" | "keychain_denied";
  signal: "none" | "banner";
  validation: "unavailable";
} {
  if (!result.ok && result.reason === "keychain_denied")
    return { state: "keychain_denied", signal: "banner", validation: "unavailable" };
  return {
    state: !result.ok && result.reason === "not_set" ? "not_set" : "checking",
    signal: "none",
    validation: "unavailable",
  };
}
