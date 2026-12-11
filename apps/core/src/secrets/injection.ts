import {
  checkFence,
  resolveLaneSecrets,
  type AuthorizationFence,
  type LaneSecretRequest,
  type ResolvedSecrets,
} from "./entitlement.ts";
import { failure, success, type KeychainPort, type Result } from "./keychain-port.ts";
import { Redactor } from "./redaction.ts";

export interface HostRegistration {
  readonly identity: LaneSecretRequest;
  /** Release only after every stream that could emit these values has closed. */
  readonly closeStreams: () => void;
}
export type StartStatus = "started" | "refused" | "unknown";
export interface TrustedSecretHost {
  /** The production adapter uses an inherited anonymous pipe; install every redactor before ACK. */
  register(secrets: ResolvedSecrets): HostRegistration;
  /** Synchronous commit boundary. Invoke fence immediately before spawn and refuse if false. */
  start(request: LaneSecretRequest, environment: Readonly<Record<string, string>>, fence: () => boolean): StartStatus;
}
export interface InjectionNotice {
  readonly code: "credential_authority_revoked_after_handoff";
  readonly request: LaneSecretRequest;
  readonly action: "owner_stop_or_redispatch";
}

/** Protection outlives transferred bytes, including uncertain starts and rotations. */
export class InjectionProtection {
  #release: (() => void)[];
  #request: LaneSecretRequest;
  #fence: AuthorizationFence;
  #notify: (notice: InjectionNotice) => void;
  #exposed = false;
  #notified = false;
  #closed = false;
  constructor(
    request: LaneSecretRequest,
    fence: AuthorizationFence,
    release: (() => void)[],
    notify: (notice: InjectionNotice) => void,
  ) {
    this.#request = request;
    this.#fence = fence;
    this.#release = release;
    this.#notify = notify;
  }
  hostRegistered(release: () => void): void {
    this.#release.push(release);
  }
  received(): void {
    this.#exposed = true;
  }
  /** C11 calls on an authorization change; the host keeps masking active values regardless. */
  revalidate(): boolean {
    if (this.#closed) return false;
    const allowed = checkFence(this.#request, this.#fence);
    if (!allowed && this.#exposed && !this.#notified) {
      this.#notify({
        code: "credential_authority_revoked_after_handoff",
        request: this.#request,
        action: "owner_stop_or_redispatch",
      });
      this.#notified = true;
    }
    return allowed;
  }
  /** Caller must establish termination and closure, not just socket disconnect or core restart. */
  closeStreams(): boolean {
    if (this.#closed) return true;
    // Host closure is the last registration, so it must succeed before core masks are removed.
    for (;;) {
      const release = this.#release.at(-1);
      if (!release) break;
      try {
        release();
      } catch {
        return false;
      }
      this.#release.pop();
    }
    this.#closed = true;
    return true;
  }
  toJSON(): never {
    throw new Error("protection_serialization_forbidden");
  }
}
export interface InjectionOutcome {
  readonly status: StartStatus;
  readonly protection: InjectionProtection;
}

function sameIdentity(a: LaneSecretRequest, b: LaneSecretRequest): boolean {
  for (const key of [
    "taskId",
    "attemptId",
    "generation",
    "mandateId",
    "mandateVersion",
    "templateId",
    "templateVersion",
    "purpose",
    "destination",
  ] as const)
    if (a[key] !== b[key]) return false;
  return (
    a.bindings.length === b.bindings.length &&
    a.bindings.every((binding, index) => {
      const other = b.bindings[index];
      return (
        other &&
        binding.envName === other.envName &&
        binding.ref.credentialId === other.ref.credentialId &&
        binding.ref.service === other.ref.service &&
        binding.ref.account === other.ref.account
      );
    })
  );
}

export class SecretHandoff {
  #secrets: ResolvedSecrets | undefined;
  #protection: InjectionProtection;
  #fence: AuthorizationFence;
  constructor(secrets: ResolvedSecrets, protection: InjectionProtection, fence: AuthorizationFence) {
    this.#secrets = secrets;
    this.#protection = protection;
    this.#fence = fence;
  }

  consume(host: TrustedSecretHost): Result<InjectionOutcome> {
    const secrets = this.#secrets;
    if (!secrets) return failure("not_permitted");
    this.#secrets = undefined; // A thrown or uncertain handoff is consumed too.
    const protection = this.#protection;
    const environment: Record<string, string> = Object.create(null);
    let status: StartStatus = "refused";
    let transferred = false;
    try {
      if (!checkFence(secrets.request, this.#fence)) return success({ status, protection });
      const registration = host.register(secrets);
      protection.hostRegistered(registration.closeStreams);
      if (!sameIdentity(secrets.request, registration.identity)) return success({ status, protection });
      secrets.visit((binding, value) => {
        environment[binding.envName] = value.use((bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      });
      let fenceCalls = 0;
      let granted = false;
      const beforeSpawn = () => {
        fenceCalls += 1;
        granted = fenceCalls === 1 && checkFence(secrets.request, this.#fence);
        return granted;
      };
      transferred = true;
      // A host loss after this point is an unknown outcome, never an automatic resend.
      status = host.start(secrets.request, environment, beforeSpawn);
      if (status === "refused" && granted) status = "unknown";
      if (
        !["started", "refused", "unknown"].includes(status) ||
        (status === "started" && (!granted || fenceCalls !== 1))
      )
        status = "unknown";
      if (status !== "refused") {
        protection.received();
        protection.revalidate();
      }
      return success({ status, protection });
    } catch {
      status = transferred ? "unknown" : "refused";
      if (transferred) protection.received();
      return success({ status, protection });
    } finally {
      for (const name of Object.keys(environment)) delete environment[name];
      secrets.dispose();
      if (status === "refused") protection.closeStreams();
    }
  }
  cancel(): void {
    if (!this.#secrets) return; // A consumed handoff cannot revoke an active host's redaction lifetime.
    this.#secrets.dispose();
    this.#secrets = undefined;
    this.#protection.closeStreams();
  }
  toJSON(): never {
    throw new Error("handoff_serialization_forbidden");
  }
}

/** Core redactors are registered before a host can observe any transferred value. */
export function prepareLaneSecrets(
  request: LaneSecretRequest,
  ports: {
    readonly keychain: KeychainPort;
    readonly fence: AuthorizationFence;
    readonly redactor: Redactor;
    readonly notify: (notice: InjectionNotice) => void;
  },
): Result<SecretHandoff> {
  const resolved = resolveLaneSecrets(request, ports.keychain, ports.fence);
  if (!resolved.ok) return resolved;
  const releases: (() => void)[] = [];
  try {
    resolved.value.visit((_binding, value) => {
      releases.push(ports.redactor.register(value));
    });
    const protection = new InjectionProtection(resolved.value.request, ports.fence, releases, ports.notify);
    return success(new SecretHandoff(resolved.value, protection, ports.fence));
  } catch {
    for (const release of releases) release();
    resolved.value.dispose();
    return failure("unavailable");
  }
}
