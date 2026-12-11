// Policy template shape (design.md D7): owner-defined defaults per (repo, task kind). Aligned with the
// protocol's `TemplateRow` / `template.save` (scope, budget) plus the fields the mandate bounds need.
import {
  SLICE1_TASK_KINDS,
  TemplateBudget,
  TemplateScope,
  type CredentialId,
  type Infer,
  type RepoId,
  type TemplateId,
  type Timestamp,
} from "@talktalk/protocol";

export type TemplateTaskKind = (typeof SLICE1_TASK_KINDS)[number];

export type TemplateScopeValue = Infer<typeof TemplateScope> & {
  /** Bot tools (Slice 2+); empty for coding tasks. */
  readonly tools: readonly string[];
  /** Push / merge / send: must stay empty (docs/security.md S5, INV-AUTHZ-011). */
  readonly externalEffects: readonly string[];
};

/** The owner's tier-3 confirmation of the credential refs a template lists (Q18). */
export interface CredentialConfirmation {
  readonly confirmationId: string;
  readonly tier: 3;
  readonly credentialIds: readonly CredentialId[];
  readonly at: Timestamp;
}

export interface Template {
  readonly id: TemplateId;
  readonly version: number;
  readonly repoId: RepoId;
  readonly taskKind: TemplateTaskKind;
  readonly scope: TemplateScopeValue;
  readonly budget: Infer<typeof TemplateBudget>;
  /** Present iff `scope.secrets` is non-empty. */
  readonly credentialConfirmation: CredentialConfirmation | null;
}
