/* RiskChip — the approval risk tier (approval-card spec; states.md §6.1 decision 2): word + glyph + colour from
 * the registry `risks`. Same discipline as StatusIndicator: no colour, icon, label or className props. */
import { Chip } from "@heroui/react";
import { RISKS, type RiskId } from "../../../../system/status.ts";
import { StaticGlyph } from "./Glyph";
import "./status.css";

export function RiskChip({ risk }: { risk: RiskId }) {
  const r = RISKS[risk];
  return (
    <Chip size="sm" color={r.tone} variant="soft" className="risk-chip" data-risk={risk} data-tier={r.tier}>
      <StaticGlyph name={r.glyph} size={12} />
      <Chip.Label>{r.label}</Chip.Label>
    </Chip>
  );
}
