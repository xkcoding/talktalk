import { Button, Tooltip } from "@heroui/react";

import { KINDS, specOf, StatusIndicator, type ReasonCode, type ReasonOf, type StatusKey } from "../status/index.ts";

interface BannerAction {
  readonly label: string;
  readonly busy?: boolean;
  readonly inactive?: boolean;
  readonly inactiveReason?: string | null;
  readonly onPress: () => void;
}

export interface BannerItem<K extends StatusKey = StatusKey> {
  readonly id: string;
  readonly status: K;
  readonly since?: number;
  readonly reason?: ReasonOf<K>;
  readonly asOf?: string | null;
  readonly detailNote?: string | null;
  readonly action?: BannerAction;
}

function twoDigits(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * `更新于 HH:mm` in the owner's local time zone (24 h). `asOf` is an ISO instant from the core;
 * a bare `HH:MM` is already local wall-clock time and is shown as is.
 */
export function formatStaleClock(asOf: string | null | undefined): string | null {
  if (asOf === null || asOf === undefined) return null;
  const trimmed = asOf.trim();
  const hmMatch = /^(\d{2}:\d{2})$/.exec(trimmed);
  if (hmMatch?.[1] !== undefined) return `更新于 ${hmMatch[1]}`;
  if (!trimmed.includes("T")) return null;
  const instant = new Date(trimmed);
  if (Number.isNaN(instant.getTime())) return null;
  return `更新于 ${twoDigits(instant.getHours())}:${twoDigits(instant.getMinutes())}`;
}

/** Pick the single highest-priority banner per pane (registry kind priority; core.* breaks ties). */
export function selectTopBanner(items: readonly BannerItem[]): BannerItem | null {
  let best: BannerItem | null = null;
  let bestPriority = Number.POSITIVE_INFINITY;
  let bestIsCore = false;
  for (const item of items) {
    const spec = specOf(item.status);
    const priority = KINDS[spec.kind].priority;
    const isCore = spec.entity === "core";
    if (best === null || priority < bestPriority || (priority === bestPriority && isCore && !bestIsCore)) {
      best = item;
      bestPriority = priority;
      bestIsCore = isCore;
    }
  }
  return best;
}

function renderStatus(item: BannerItem) {
  const status: StatusKey = item.status;
  const reason: ReasonCode | undefined = item.reason;
  const props: {
    status: StatusKey;
    placement: "row";
    since?: number;
    reason?: ReasonOf<StatusKey>;
  } = {
    status,
    placement: "row",
  };
  if (item.since !== undefined) props.since = item.since;
  if (reason !== undefined) props.reason = reason;
  return <StatusIndicator {...props} />;
}

export interface BannerHostProps {
  readonly items: readonly BannerItem[];
}

export function BannerHost({ items }: BannerHostProps) {
  const top = selectTopBanner(items);
  if (top === null) return null;

  const isError = specOf(top.status).kind === "error";
  const staleStamp = formatStaleClock(top.asOf);
  const action = top.action;

  const actionNode =
    action === undefined ? null : action.inactive === true && action.inactiveReason ? (
      <Tooltip delay={150}>
        <Tooltip.Trigger>
          <Button
            size="sm"
            variant="tertiary"
            className="ml-auto min-h-[28px]"
            aria-disabled="true"
            aria-label={`${action.label}，${action.inactiveReason}`}
            onPress={() => undefined}
            data-testid="banner-action"
          >
            {action.label}
          </Button>
        </Tooltip.Trigger>
        <Tooltip.Content>{action.inactiveReason}</Tooltip.Content>
      </Tooltip>
    ) : (
      <Button
        size="sm"
        variant="tertiary"
        className="ml-auto min-h-[28px]"
        isPending={action.busy === true}
        aria-disabled={action.busy === true || action.inactive === true}
        data-busy={action.busy === true ? "true" : "false"}
        onPress={() => {
          if (action.busy === true || action.inactive === true) return;
          action.onPress();
        }}
        data-testid="banner-action"
      >
        {action.busy === true ? <StatusIndicator status="core.reconnecting" placement="icon" /> : null}
        {action.label}
      </Button>
    );

  const noteNode =
    top.detailNote !== null && top.detailNote !== undefined && top.detailNote.length > 0 ? (
      <span className="text-caption text-muted" data-testid="banner-error-note">
        {top.detailNote}
      </span>
    ) : null;

  if (isError) {
    return (
      <div
        role="alert"
        className="shell-banner text-ui"
        data-testid="pane-banner"
        data-banner-id={top.id}
        data-banner-status={top.status}
      >
        {renderStatus(top)}
        {staleStamp !== null && (
          <span className="shell-stale-stamp text-caption text-muted" data-testid="stale-stamp">
            {staleStamp}
          </span>
        )}
        {noteNode}
        {actionNode}
      </div>
    );
  }

  return (
    <output
      className="shell-banner text-ui"
      data-testid="pane-banner"
      data-banner-id={top.id}
      data-banner-status={top.status}
    >
      {renderStatus(top)}
      {staleStamp !== null && (
        <span className="shell-stale-stamp text-caption text-muted" data-testid="stale-stamp">
          {staleStamp}
        </span>
      )}
      {noteNode}
      {actionNode}
    </output>
  );
}
