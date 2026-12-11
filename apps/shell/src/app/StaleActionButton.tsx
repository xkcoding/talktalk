import { Button, Tooltip } from "@heroui/react";

import { labelOf } from "../status/registry.ts";

export interface StaleActionButtonProps {
  readonly label: string;
  readonly stale: boolean;
  readonly staleReason?: string;
  readonly busy?: boolean;
  readonly testId?: string;
  readonly onPress: () => void;
}

/**
 * Action control that needs fresh core state (INV-SHELL-004):
 * while stale, it stays focusable with `aria-disabled="true"` and exposes the reason via tooltip
 * and `aria-label` (never silently disabled or unreachable by keyboard).
 */
export function StaleActionButton({
  label,
  stale,
  staleReason,
  busy = false,
  testId,
  onPress,
}: StaleActionButtonProps) {
  const reason = staleReason ?? labelOf("core.disconnected");
  const inactive = stale || busy;

  if (stale) {
    return (
      <Tooltip delay={150}>
        <Tooltip.Trigger>
          <Button
            size="sm"
            variant="secondary"
            className="min-h-[28px]"
            aria-disabled="true"
            aria-label={`${label}，${reason}`}
            data-testid={testId}
            data-stale-disabled="true"
            onPress={() => undefined}
          >
            {label}
          </Button>
        </Tooltip.Trigger>
        <Tooltip.Content data-testid={testId !== undefined ? `${testId}-tooltip` : undefined}>{reason}</Tooltip.Content>
      </Tooltip>
    );
  }

  return (
    <Button
      size="sm"
      variant="secondary"
      className="min-h-[28px]"
      aria-busy={busy}
      aria-disabled={inactive}
      {...(testId !== undefined ? { "data-testid": testId } : {})}
      onPress={() => {
        if (!inactive) onPress();
      }}
    >
      {label}
    </Button>
  );
}
