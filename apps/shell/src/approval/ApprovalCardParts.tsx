import { Button, Input, Kbd, Separator, Tooltip } from "@heroui/react";
import type { RefObject } from "react";

import { RISKS } from "../status/registry.ts";
import { RiskChip } from "../status/RiskChip.tsx";
import { StatusIndicator } from "../status/StatusIndicator.tsx";
import {
  approvalReasonCode,
  approvalStatusKey,
  formatApprovalActionPreview,
  formatClockHm,
  type ApprovalCardProjection,
} from "./types.ts";

export function KeyHint({
  keys,
  light = false,
}: {
  readonly keys: readonly ("command" | "option" | "enter" | "delete")[];
  readonly light?: boolean;
}) {
  return (
    <Kbd variant={light ? "light" : "default"} className={light ? "kbd-on-accent text-accent-foreground ml-1" : "ml-1"}>
      {keys.map((k) => (
        <Kbd.Abbr key={k} keyValue={k} />
      ))}
    </Kbd>
  );
}

export function StaleAction({
  label,
  reason,
  variant,
  testId,
}: {
  readonly label: string;
  readonly reason: string;
  readonly variant: "primary" | "tertiary" | "danger-soft";
  readonly testId: string;
}) {
  return (
    <Tooltip delay={150}>
      <Tooltip.Trigger>
        <Button
          size="sm"
          variant={variant}
          className="min-h-[28px] opacity-55"
          aria-disabled="true"
          aria-label={`${label}，${reason}`}
          data-testid={testId}
          data-stale-disabled="true"
          onPress={() => undefined}
        >
          {label}
        </Button>
      </Tooltip.Trigger>
      <Tooltip.Content>{reason}</Tooltip.Content>
    </Tooltip>
  );
}

export function formatGrantDetails(projection: ApprovalCardProjection): string | null {
  const { approval } = projection;
  if (approval.grantPreview !== undefined && approval.grantPreview.length > 0) {
    return approval.grantPreview;
  }
  const parts: string[] = [];
  if (approval.action.argv !== undefined && approval.action.argv.length > 0) {
    parts.push(`命令：${approval.action.argv.join(" ")}`);
  }
  if (approval.action.cwd !== undefined) {
    parts.push(`目录：${approval.action.cwd}`);
  }
  if (approval.flags.includes("interpreter") && approval.action.contentDigest !== undefined) {
    parts.push(`脚本摘要：${approval.action.contentDigest}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function ApprovalReceipt({
  projection,
  cardRef,
}: {
  readonly projection: ApprovalCardProjection;
  readonly cardRef?: (el: HTMLElement | null) => void;
}) {
  const { approval, agentName, laneLabel, changeId } = projection;
  const cardLabel = `${agentName} › ${laneLabel}`;
  const actionPreview = formatApprovalActionPreview(approval.action);
  const displayTime = formatClockHm(projection.resolvedAt ?? approval.since);

  if (approval.state === "superseded") {
    const supersededReason = approvalReasonCode("superseded", approval.reason);
    return (
      <output
        ref={cardRef}
        className="approval-card__receipt text-ui"
        aria-label={cardLabel}
        inert
        data-testid="approval-superseded"
        data-approval-id={approval.id}
        data-approval-state="superseded"
        data-superseded="true"
      >
        <StatusIndicator
          status="approval.superseded"
          placement="row"
          {...(supersededReason !== undefined ? { reason: supersededReason } : {})}
        />
        <code className="text-caption min-w-0 truncate font-mono">{actionPreview}</code>
        <span className="text-caption text-muted tabular-nums">
          {agentName} · {changeId} · {displayTime}
        </span>
      </output>
    );
  }

  const receiptNote = approval.note?.trim();
  return (
    <output
      ref={cardRef}
      className="approval-card__receipt text-ui"
      tabIndex={-1}
      aria-label={cardLabel}
      data-testid="approval-receipt"
      data-approval-id={approval.id}
      data-approval-state={approval.state}
    >
      <StatusIndicator status={approvalStatusKey(approval.state)} placement="label" />
      <code className="text-caption min-w-0 truncate font-mono">{actionPreview}</code>
      <span className="text-caption text-muted tabular-nums">
        {agentName} · {changeId} · {displayTime}
      </span>
      {receiptNote !== undefined && receiptNote.length > 0 && (
        <span className="text-caption text-muted" data-testid="approval-receipt-note">
          “{receiptNote}”
        </span>
      )}
    </output>
  );
}

export function ApprovalDetails({
  detailsId,
  projection,
  grantText,
  noteText,
  onNoteChange,
  onDenyWithNote,
  noteInputRef,
  isBusy,
  stale,
  isDeliveryFailed,
}: {
  readonly detailsId: string;
  readonly projection: ApprovalCardProjection;
  readonly grantText: string | null;
  readonly noteText: string;
  readonly onNoteChange: (value: string) => void;
  readonly onDenyWithNote: () => void;
  readonly noteInputRef: RefObject<HTMLInputElement | null>;
  readonly isBusy: boolean;
  readonly stale: boolean;
  readonly isDeliveryFailed: boolean;
}) {
  const { approval, agentName } = projection;
  const risks = approval.risks.length > 0 ? approval.risks : (["scope"] as const);

  return (
    <div id={detailsId} className="flex flex-col gap-3" data-testid="approval-details">
      <Separator />
      <ul className="m-0 flex list-none flex-col gap-2 p-0 text-ui" data-testid="approval-reasons">
        {risks.map((risk) => (
          <li key={risk} className="flex items-center gap-2">
            <span className="flex w-24 flex-none">
              <RiskChip risk={risk} />
            </span>
            <span className="min-w-0 text-ui">
              {projection.reasonLines?.[risk] ?? `${RISKS[risk].label}操作，需要由你确认`}
            </span>
          </li>
        ))}
      </ul>

      {grantText !== null && (
        <div
          className="bg-surface-secondary text-caption text-muted rounded-lg px-2.5 py-2 font-mono"
          data-testid="approval-grant-scope"
        >
          本任务授权范围：{grantText}
        </div>
      )}

      {projection.evidenceLines !== undefined && projection.evidenceLines.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-ui" data-testid="approval-evidence">
          {projection.evidenceLines.map(([key, text]) => (
            <li key={`${key}-${text}`} className="flex items-baseline gap-3">
              <code className="text-caption text-muted flex-none font-mono">{key}</code>
              <span className="min-w-0">{text}</span>
            </li>
          ))}
        </ul>
      )}

      {!isDeliveryFailed && (
        <Input
          ref={noteInputRef}
          aria-label={`给 ${agentName} 的备注`}
          placeholder={`给 ${agentName} 的备注，按回车拒绝`}
          value={noteText}
          disabled={isBusy || stale}
          data-testid="approval-note-input"
          onChange={(e) => onNoteChange(e.target.value)}
          onKeyDown={(e) => {
            // Plain ↩ denies with the note; modified ↩ (⌘↩, ⌥⌘↩) is the queue's shortcut table.
            if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
            if (e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.stopPropagation();
            onDenyWithNote();
          }}
          fullWidth
        />
      )}
    </div>
  );
}
