/* Status components: the only place that renders a state, a risk tier, a count badge or a status colour
 * (states.md §8; lint rules status-tone / status-primitive / status-literal in design/scripts/lint.ts). */
export { StatusIndicator, LONG_TASK_MS, type Placement } from "./StatusIndicator";
export { RiskChip } from "./RiskChip";
export { CountBadge, StatusCapsule } from "./Counts";
export { KindLegend } from "./KindLegend";
export { labelOf, reasonOf, aggregate } from "./registry";
export { PROPOSED, isProposed, type AnyStatusKey, type ProposedKey } from "./proposed";
export { counter, formatDuration } from "./format";
export type { StatusKey, RiskId, ReasonOf } from "../../../../system/status.ts";
