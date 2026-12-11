import {
  isIdOf,
  type AttemptId,
  type MandateId,
  type TaskId,
  type TemplateId,
} from "../../../../packages/protocol/src/ids.ts";
import {
  KEYCHAIN_SERVICE,
  failure,
  success,
  type CredentialRef,
  type KeychainPort,
  type Result,
} from "./keychain-port.ts";
import { SecretValue } from "./secret-value.ts";

export interface SecretBinding {
  readonly ref: CredentialRef;
  readonly envName: string;
}
export interface LaneSecretRequest {
  readonly taskId: TaskId;
  readonly attemptId: AttemptId;
  readonly generation: number;
  readonly mandateId: MandateId;
  readonly mandateVersion: number;
  readonly templateId: TemplateId;
  readonly templateVersion: number;
  readonly purpose: "agent" | "verification";
  readonly destination: string;
  readonly bindings: readonly SecretBinding[];
}
export interface Entitlement {
  readonly source: "owner_template" | "agent_grant";
  readonly state: "active" | "revoked" | "unknown";
  readonly taskId: TaskId;
  readonly attemptId: AttemptId;
  readonly generation: number;
  readonly mandateId: MandateId;
  readonly mandateVersion: number;
  readonly templateId: TemplateId;
  readonly templateVersion: number;
  readonly destinations: readonly string[];
  readonly bindings: readonly SecretBinding[];
}
/** Trusted authorization module supplies a fresh snapshot, not caller-provided grant data. */
export type AuthorizationFence = (request: LaneSecretRequest) => Entitlement | undefined;
const RESERVED = new Set([
  "HOME",
  "CODEX_HOME",
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "PWD",
  "OLDPWD",
  "TMPDIR",
  "TMP",
  "TEMP",
  "ENV",
  "BASH_ENV",
  "ZDOTDIR",
  "IFS",
  "CDPATH",
  "COMSPEC",
  "PATHEXT",
]);
const RESERVED_PREFIX =
  /^(?:TT_|XDG_|LD_|DYLD_|NODE_|BUN_|PYTHON|RUBY|PERL|JAVA|JDK_|NPM_|npm_|GIT_|SSH_|SSL_|OPENSSL_)/;
export function safeEnvName(name: string): boolean {
  return (
    /^[A-Z_][A-Z0-9_]{0,127}$/.test(name) &&
    !RESERVED.has(name) &&
    !RESERVED_PREFIX.test(name) &&
    !/(?:^|_)PROXY$/.test(name)
  );
}
function validBindings(bindings: readonly SecretBinding[]): boolean {
  const names = new Set<string>();
  const refs = new Set<string>();
  if (bindings.length > 64) return false;
  for (const { ref, envName } of bindings) {
    if (
      !safeEnvName(envName) ||
      names.has(envName) ||
      refs.has(ref.credentialId) ||
      ref.service !== KEYCHAIN_SERVICE ||
      ref.account !== ref.credentialId ||
      !isIdOf("cred", ref.credentialId)
    )
      return false;
    names.add(envName);
    refs.add(ref.credentialId);
  }
  return true;
}
function sameBinding(a: SecretBinding, b: SecretBinding): boolean {
  return (
    a.envName === b.envName &&
    a.ref.credentialId === b.ref.credentialId &&
    a.ref.account === b.ref.account &&
    a.ref.service === b.ref.service
  );
}

/** Binding covers the exact ref/env set, destination and immutable attempt/mandate/template versions. */
export function entitled(request: LaneSecretRequest, entitlement: Entitlement | undefined): boolean {
  if (
    request.purpose !== "agent" ||
    !entitlement ||
    entitlement.source !== "owner_template" ||
    entitlement.state !== "active"
  )
    return false;
  if (
    !isIdOf("task", request.taskId) ||
    !isIdOf("attempt", request.attemptId) ||
    !isIdOf("mandate", request.mandateId) ||
    !isIdOf("template", request.templateId)
  )
    return false;
  for (const key of ["generation", "mandateVersion", "templateVersion"] as const)
    if (!Number.isSafeInteger(request[key]) || request[key] < 1) return false;
  for (const key of [
    "taskId",
    "attemptId",
    "generation",
    "mandateId",
    "mandateVersion",
    "templateId",
    "templateVersion",
  ] as const)
    if (request[key] !== entitlement[key]) return false;
  if (!request.destination || !entitlement.destinations.includes(request.destination)) return false;
  if (
    !validBindings(request.bindings) ||
    !validBindings(entitlement.bindings) ||
    request.bindings.length !== entitlement.bindings.length
  )
    return false;
  return request.bindings.every((binding) => entitlement.bindings.some((allowed) => sameBinding(binding, allowed)));
}
export function checkFence(request: LaneSecretRequest, fence: AuthorizationFence): boolean {
  try {
    return entitled(request, fence(request));
  } catch {
    return false;
  }
}

export function freezeRequest(request: LaneSecretRequest): LaneSecretRequest {
  return Object.freeze({
    ...request,
    bindings: Object.freeze(
      request.bindings.map(({ ref, envName }) => Object.freeze({ ref: Object.freeze({ ...ref }), envName })),
    ),
  });
}

/** Owned transient resolution; cannot be serialized into an outbox or ordinary socket frame. */
export class ResolvedSecrets {
  #entries: { binding: SecretBinding; value: SecretValue }[];
  #disposed = false;
  readonly request: LaneSecretRequest;
  constructor(request: LaneSecretRequest, entries: { binding: SecretBinding; value: SecretValue }[]) {
    this.request = request;
    this.#entries = entries;
    Object.freeze(this);
  }
  visit(consume: (binding: SecretBinding, value: SecretValue) => void): void {
    if (this.#disposed) throw new Error("resolution_disposed");
    for (const { binding, value } of this.#entries) consume(binding, value);
  }
  dispose(): void {
    this.#disposed = true;
    for (const { value } of this.#entries) value.dispose();
    this.#entries = [];
  }
  toJSON(): never {
    throw new Error("resolution_serialization_forbidden");
  }
}

/** Reads are all-or-nothing; no native fallback or automatic retry on any failure. */
export function resolveLaneSecrets(
  request: LaneSecretRequest,
  keychain: KeychainPort,
  fence: AuthorizationFence,
): Result<ResolvedSecrets> {
  let stable: LaneSecretRequest;
  try {
    stable = freezeRequest(request);
  } catch {
    return failure("not_permitted");
  }
  if (!checkFence(stable, fence)) return failure("not_permitted");
  const entries: { binding: SecretBinding; value: SecretValue }[] = [];
  let transferred = false;
  try {
    for (const binding of stable.bindings) {
      if (!checkFence(stable, fence)) return failure("not_permitted");
      const read = keychain.read(binding.ref, { kind: "lane", request: stable });
      if (!read.ok) return read;
      entries.push({ binding, value: read.value });
    }
    if (!checkFence(stable, fence)) return failure("not_permitted");
    const resolved = new ResolvedSecrets(stable, entries);
    transferred = true;
    return success(resolved);
  } catch {
    return failure("unavailable");
  } finally {
    if (!transferred) for (const entry of entries) entry.value.dispose();
  }
}
