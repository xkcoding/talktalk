// Appending a grant (spec "Grants"; design.md D5; INV-AUTHZ-003, INV-AUTHZ-010): only from the
// owner's "Allow for task" answer, only when the pipeline itself offers that option for the action
// against the current mandate (tier ≤ 2, no inherent S5 reason, an exact matcher exists), and only to
// that subject's mandate (a grant ends with it). The grant is the matcher the owner was shown.
import type { ApprovalId, GrantId, Timestamp } from "@talktalk/protocol";

import type { ReadContext } from "../../store/types.ts";
import type { AuthzError } from "../errors.ts";
import type { Grant } from "../mandate/model.ts";
import { changeMandate, type ChangeRequest, type MandateChange } from "../mandate/widen.ts";
import { decide } from "../pipeline/decide.ts";

export interface AppendGrantRequest extends ChangeRequest {
  /** The normalized action the owner answered (as stored with the approval). */
  readonly action: unknown;
  readonly approvalId: ApprovalId;
  readonly grantId: GrantId;
  readonly at: Timestamp;
  /** The same secret detector the decision used (C3 redactor with injected values). */
  readonly secretFound?: (text: string) => boolean;
}

export function appendGrant(ctx: ReadContext, request: AppendGrantRequest): MandateChange {
  return changeMandate(
    ctx,
    request,
    "grant",
    (mandate) => {
      const decision = decide({
        action: request.action,
        mandate,
        ...(request.secretFound === undefined ? {} : { secretFound: request.secretFound }),
      });
      const preview = decision.grantPreview;
      if (decision.outcome !== "owner" || !decision.options.includes("allow_for_task") || preview === undefined) {
        const why =
          decision.outcome === "owner"
            ? `tier ${decision.tier} with reasons ${decision.reasons.join(", ")}`
            : `already ${decision.outcome}`;
        const error: AuthzError = {
          code: "not_grantable",
          message: `"Allow for task" is not offered for this action (${why})`,
        };
        return error;
      }
      const grant: Grant = {
        id: request.grantId,
        matcher: preview.matcher,
        approvalId: request.approvalId,
        createdBy: "owner",
        at: request.at,
      };
      return { ...mandate, grants: [...mandate.grants, grant] };
    },
    { approvalId: request.approvalId, grantId: request.grantId },
  );
}
