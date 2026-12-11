// Coverage gaps (spec "Coverage gaps recorded and shown"; INV-AUTHZ-008): action classes the adapter
// cannot gate are recorded on the mandate at dispatch and never presented as gated.
import { ACTION_KINDS } from "@talktalk/protocol";

import { coverageGaps, type Capabilities } from "../../adapters/contract.ts";
import type { ActionKind } from "../action.ts";

/** Every action class the adapter does not declare `gated` (an undeclared class is a gap). */
export function coverageGapsOf(capabilities: Capabilities): ActionKind[] {
  return coverageGaps(capabilities);
}

export interface CoverageSummary {
  /** Action classes the agent asks before running; shown as gated. */
  readonly gated: readonly ActionKind[];
  /** Action classes the agent may run without asking; listed on the dispatch card. */
  readonly gaps: readonly ActionKind[];
}

/** What the dispatch card shows, from the mandate's recorded gaps only: a gap is never in `gated`. */
export function coverageSummary(mandate: { readonly coverageGaps: readonly ActionKind[] }): CoverageSummary {
  const gaps = ACTION_KINDS.filter((kind) => mandate.coverageGaps.includes(kind));
  return { gated: ACTION_KINDS.filter((kind) => !gaps.includes(kind)), gaps };
}
