import {
  readinessFrom,
  refuse,
  type Capabilities,
  type InstanceConfig,
  type OpResult,
  type Readiness,
  type SessionIdentity,
} from "../contract.ts";
import { sameSession } from "./request-state.ts";

const brand: unique symbol = Symbol("CodexDriver readiness");
export interface DriverReadiness extends Readiness {
  readonly [brand]: true;
}
interface Proof {
  identity: SessionIdentity;
  context: string;
  policy: string;
  initialized: boolean;
}
const proofs = new WeakMap<DriverReadiness, Proof>();
/** Only the driver's protected inspection path mints proofs; plain objects and clones fail validation. */
export abstract class CodexDriverDiscovery {
  protected certify(
    instance: InstanceConfig,
    context: { readonly identity: SessionIdentity },
    version: string | undefined,
    policy: { thread(): unknown },
    capabilities: Capabilities,
    installed: boolean,
    loggedIn: boolean,
  ): OpResult<DriverReadiness> {
    if (instance.driver !== "codex" || instance.instanceId !== context.identity.instanceId)
      return refuse("invalid_origin", "driver_instance_mismatch");
    const readiness = readinessFrom(instance, capabilities, {
      installed,
      loggedIn,
      ...(version === undefined ? {} : { version }),
    });
    const proof: DriverReadiness = Object.freeze({ ...readiness, [brand]: true as const });
    proofs.set(proof, {
      identity: structuredClone(context.identity),
      context: JSON.stringify(context),
      policy: JSON.stringify(policy.thread()),
      initialized: false,
    });
    return { ok: true, value: proof };
  }
}
export function readinessValid(
  proof: DriverReadiness,
  identity: SessionIdentity,
  policy?: { thread(): unknown },
  initialized = false,
): boolean {
  const stored = proofs.get(proof);
  return (
    stored !== undefined &&
    proof.status === "ready" &&
    sameSession(stored.identity, identity) &&
    (policy === undefined || stored.policy === JSON.stringify(policy.thread())) &&
    (!initialized || stored.initialized)
  );
}
export function readinessForLaunch(proof: DriverReadiness, context: { readonly identity: SessionIdentity }): boolean {
  return readinessValid(proof, context.identity) && proofs.get(proof)?.context === JSON.stringify(context);
}
export function initializeReadiness(proof: DriverReadiness, version: string | undefined): OpResult<true> {
  const stored = proofs.get(proof);
  if (!stored || proof.status !== "ready" || version !== proof.detectedVersion)
    return refuse("not_ready", "initialize_version_not_approved");
  stored.initialized = true;
  return { ok: true, value: true };
}

export function publicReadiness(proof: DriverReadiness): Readiness {
  const { [brand]: _brand, ...view } = proof;
  return structuredClone(view);
}
