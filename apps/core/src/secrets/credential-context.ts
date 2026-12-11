import type { AttemptId, CredentialId, MandateId, TaskId, TemplateId } from "@talktalk/protocol";

/** Shared credential metadata and authorization context; no storage or entitlement dependency. */
export const KEYCHAIN_SERVICE = "dev.talktalk.credentials";
export interface CredentialRef {
  readonly credentialId: CredentialId;
  readonly service: typeof KEYCHAIN_SERVICE;
  readonly account: CredentialId;
}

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

/** Trusted integration: owner confirmation for CRUD, or current entitlement for reads only. */
export interface OwnerConfirmation {
  readonly kind: "owner";
  readonly confirmationId: string;
}
export type ReadContext = OwnerConfirmation | { readonly kind: "lane"; readonly request: LaneSecretRequest };
