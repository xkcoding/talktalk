import type { Ports } from "../kernel/ports.ts";
import { HelperConnections } from "./helper-fences.ts";
import type { Helpers, HelperRegistration } from "./helper-registry.ts";
import type { Peer } from "./peer.ts";
import { matchesToken, tokenVerifier } from "./token.ts";

const noop = () => {};

export type Principal =
  | { readonly kind: "owner"; readonly uid: number; readonly pid: number }
  | { readonly kind: "helper"; readonly registration: HelperRegistration };

export interface Session {
  readonly principal: Principal;
  valid(): Promise<boolean>;
  close(): void;
}

/** All authentication failures have one public diagnosis; callers never echo hello or exceptions. */
export class Authenticator {
  readonly helperConnections: HelperConnections;
  readonly #uid: number;
  readonly #helpers: Helpers;
  readonly #ports: Ports;
  #owner: string;
  #ownerUntil: number;
  readonly #ownerClosures = new Set<() => void>();

  constructor(uid: number, ownerToken: string, helpers: Helpers, ports: Ports, ownerUntil = Infinity) {
    this.helperConnections = new HelperConnections(ports.ids);
    this.#uid = uid;
    this.#owner = tokenVerifier("owner", ownerToken);
    this.#helpers = helpers;
    this.#ports = ports;
    this.#ownerUntil = ownerUntil;
  }

  rotateOwner(token: string, expiresAt = Infinity): void {
    this.#owner = tokenVerifier("owner", token);
    this.#ownerUntil = expiresAt;
    for (const close of this.#ownerClosures) close();
  }

  async authenticate(input: {
    endpoint: "owner" | "helper";
    peer: Peer | undefined;
    token: unknown;
    laneId?: string;
    hostPid?: number;
    disconnect: () => void;
  }): Promise<Session | undefined> {
    const peer = input.peer;
    if (!peer || peer.uid !== this.#uid || !Number.isSafeInteger(peer.pid) || peer.pid <= 0 || peer.sandbox !== "clear")
      return undefined;
    let principal: Principal;
    let expiresAt: number;
    let verify: () => Promise<boolean>;
    if (input.endpoint === "owner") {
      const verifier = this.#owner;
      if (!matchesToken("owner", input.token, verifier)) return undefined;
      principal = { kind: "owner", uid: peer.uid, pid: peer.pid };
      expiresAt = this.#ownerUntil;
      verify = () => Promise.resolve(this.#owner === verifier);
    } else {
      let registration: HelperRegistration | undefined;
      try {
        registration = await this.#helpers.read(input.laneId ?? "");
      } catch {
        return undefined;
      }
      if (
        !registration ||
        registration.uid !== peer.uid ||
        registration.hostPid !== peer.pid ||
        input.hostPid !== peer.pid ||
        !matchesToken("helper", input.token, registration.verifier)
      )
        return undefined;
      const accepted = registration;
      principal = { kind: "helper", registration };
      expiresAt = registration.expiresAt;
      verify = async () => {
        const current = await this.#helpers.read(accepted.laneId);
        return current !== undefined && JSON.stringify(current) === JSON.stringify(accepted);
      };
    }
    if (!(expiresAt > this.#ports.clock.wallMs())) return undefined;
    let closed = false;
    let cancelExpiry = noop;
    let unwatch = noop;
    const close = () => {
      closed = true;
      cancelExpiry();
      unwatch();
      this.#ownerClosures.delete(invalidate);
    };
    const invalidate = () => {
      if (closed) return;
      close();
      input.disconnect();
    };
    const valid = async () => {
      if (closed) return false;
      let verified = false;
      try {
        verified = await verify();
      } catch {
        /* Lost inspection fails closed. */
      }
      if (closed) return false;
      if (!verified || expiresAt <= this.#ports.clock.wallMs()) {
        invalidate();
        return false;
      }
      return true;
    };
    if (Number.isFinite(expiresAt))
      cancelExpiry = this.#ports.scheduler.after(expiresAt - this.#ports.clock.wallMs(), invalidate);
    if (principal.kind === "owner") this.#ownerClosures.add(invalidate);
    else
      unwatch = this.#helpers.watch(() => {
        void valid();
      });
    if (!(await valid())) return undefined;
    return { principal, valid, close };
  }
}
