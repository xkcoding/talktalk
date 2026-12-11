import { Chip } from "@heroui/react";

import { StaticGlyph } from "../icons/MorphGlyph.tsx";
import { RISKS, type RiskId } from "./registry.ts";

import "./status.css";

export interface RiskChipProps {
  readonly risk: RiskId;
}

export function RiskChip({ risk }: RiskChipProps) {
  const spec = RISKS[risk];
  return (
    <Chip size="sm" color={spec.tone} variant="soft" className="risk-chip" data-risk={risk} data-tier={spec.tier}>
      <StaticGlyph name={spec.glyph} size={12} />
      <Chip.Label>{spec.label}</Chip.Label>
    </Chip>
  );
}
