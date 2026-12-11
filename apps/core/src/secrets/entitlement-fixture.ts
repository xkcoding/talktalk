import type { Entitlement, LaneSecretRequest } from "./entitlement.ts";
import { MemoryKeychain } from "./keychain-fake.ts";
import { credentialRef, ScopedKeychain } from "./keychain-port.ts";
import { SecretValue } from "./secret-value.ts";

/** Deterministic fixtures shared by the owned conformance suites. No native fallback. */
export function entitlementFixture() {
  const backend = new MemoryKeychain();
  const keychain = new ScopedKeychain(backend, () => true);
  const refs = [
    credentialRef("cred_00000000000000000000000001"),
    credentialRef("cred_00000000000000000000000002"),
    credentialRef("cred_00000000000000000000000003"),
  ];
  for (const [index, ref] of refs.entries()) {
    const value = SecretValue.fromText(`opaque-synthetic-credential-${index}`);
    keychain.create(ref, value, { kind: "owner", confirmationId: "synthetic-fixture-confirmation" });
    value.dispose();
  }
  backend.calls.length = 0;
  const request: LaneSecretRequest = {
    taskId: "task_00000000000000000000000001",
    attemptId: "attempt_00000000000000000000000001",
    generation: 1,
    mandateId: "mandate_00000000000000000000000001",
    mandateVersion: 1,
    templateId: "template_00000000000000000000000001",
    templateVersion: 1,
    purpose: "agent",
    destination: "approved-host",
    bindings: refs.slice(0, 2).map((ref, index) => ({ ref, envName: `PROVIDER_${index}_KEY` })),
  };
  const entitlement: Entitlement = {
    ...request,
    source: "owner_template",
    state: "active",
    destinations: [request.destination],
  };
  return { backend, keychain, request, entitlement };
}
