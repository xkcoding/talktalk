// Coverage gaps (spec "Coverage gaps recorded and shown"; INV-AUTHZ-008): action classes the adapter
// cannot gate are recorded on the mandate at dispatch and never presented as gated.
import { coverageGaps, type Capabilities } from "../../adapters/contract.ts";
import type { ActionKind } from "../action.ts";

/** Every action class the adapter does not declare `gated` (an undeclared class is a gap). */
export function coverageGapsOf(capabilities: Capabilities): ActionKind[] {
  return coverageGaps(capabilities);
}
