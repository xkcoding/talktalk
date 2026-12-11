import { Avatar, Button, Card, Input, Kbd, Separator, Tooltip } from "@heroui/react";
import { useId, useRef, useState } from "react";

import { Icon } from "../icons/Icon.tsx";
import { labelOf, RISKS } from "../status/registry.ts";
import { RiskChip } from "../status/RiskChip.tsx";
import { StatusIndicator } from "../status/StatusIndicator.tsx";
import {
  allowsTaskScope,
  approvalReasonCode,
  approvalStatusKey,
  buildApprovalAnswerCommand,
  buildApprovalResendCommand,
  effectiveApprovalTier,
  formatApprovalActionPreview,
  formatClockHm,
  isApprovalReceiptState,
  isPermissionWidening,
  parseTimestampMs,
  primaryRiskOf,
  type ApprovalCardProjection,
  type ApprovalCommand,
  type Tier12Decision,
  type Tier3Decision,
} from "./types.ts";

import "./approval.css";

export interface ApprovalCardProps {
  readonly projection: ApprovalCardProjection;
  readonly onCommand: (command: ApprovalCommand) => void;
  readonly stale?: boolean;
  readonly active?: boolean;
  readonly defaultExpanded?: boolean;
  readonly expanded?: boolean;
  readonly onExpandedChange?: (expanded: boolean) => void;
  readonly pendingDecision?: Tier12Decision;
  readonly cardRef?: (el: HTMLElement | null) => void;
  readonly onActivate?: () => void;
}

function KeyHint({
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

function StaleAction({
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

function formatGrantDetails(projection: ApprovalCardProjection): string | null {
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

export function ApprovalCard({
  projection,
  onCommand,
  stale = false,
  active = true,
  defaultExpanded = false,
  expanded: controlledExpanded,
  onExpandedChange,
  pendingDecision,
  cardRef,
  onActivate,
}: ApprovalCardProps) {
  const { approval, attentionId, agentName, agentMono, laneLabel, changeId, impactLine } = projection;
  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded);
  const [noteText, setNoteText] = useState("");
  const [chosenDecision, setChosenDecision] = useState<Tier12Decision | undefined>(pendingDecision);
  const [prevState, setPrevState] = useState(approval.state);
  const detailsId = useId();
  const summaryDescId = useId();
  const noteInputRef = useRef<HTMLInputElement>(null);

  // When an approval becomes superseded or expired, discard any typed note immediately.
  if (prevState !== approval.state) {
    setPrevState(approval.state);
    if (approval.state === "superseded" || approval.state === "expired") {
      setNoteText("");
      if (controlledExpanded === undefined) setInternalExpanded(false);
    }
  }

  const expanded = controlledExpanded ?? internalExpanded;
  const setExpanded = (next: boolean) => {
    if (controlledExpanded === undefined) setInternalExpanded(next);
    onExpandedChange?.(next);
  };

  const tier = effectiveApprovalTier(approval);
  const canAllowForTask = allowsTaskScope(approval);
  const isNetwork = approval.action.kind === "network";
  const widening = isPermissionWidening(approval);
  const statusKey = approvalStatusKey(approval.state);
  const sinceMs = parseTimestampMs(approval.since);
  const actionPreview = formatApprovalActionPreview(approval.action);
  const displayTime = formatClockHm(projection.resolvedAt ?? approval.since);
  const primaryRisk = primaryRiskOf(approval.risks);
  const cardLabel = `${agentName} › ${laneLabel}`;
  const staleReason = `${labelOf("core.disconnected")}，当前无法确认状态`;

  const issueDecision = (decision: Tier12Decision, noteOverride?: string) => {
    if (stale || approval.state !== "pending") return;
    setChosenDecision(decision);
    if (tier === 3) {
      if (decision === "allow_for_task") return;
      const tier3Decision: Tier3Decision = decision;
      onCommand(buildApprovalAnswerCommand(attentionId, 3, tier3Decision, noteOverride));
      return;
    }
    onCommand(buildApprovalAnswerCommand(attentionId, tier, decision, noteOverride));
  };

  const issueResend = () => {
    if (stale || approval.state !== "delivery_failed") return;
    onCommand(buildApprovalResendCommand(approval.id));
  };

  // Collapsed receipt for confirmed outcomes (allowed_once, allowed_for_task, denied).
  if (isApprovalReceiptState(approval.state)) {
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
        <StatusIndicator status={statusKey} placement="label" />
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

  // Flattened and inert receipt when superseded before an answer took effect.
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

  const isExpired = approval.state === "expired";
  const isSending = approval.state === "sending";
  const isDeliveryFailed = approval.state === "delivery_failed";
  const activeDecision = pendingDecision ?? chosenDecision ?? approval.decision;
  const grantText = canAllowForTask ? formatGrantDetails(projection) : null;
  const riskWord = RISKS[primaryRisk].label;
  const expiredReason = approvalReasonCode("expired", approval.reason);
  const failedReason = approvalReasonCode("delivery_failed", approval.reason);

  return (
    <article
      ref={cardRef}
      aria-label={cardLabel}
      aria-describedby={summaryDescId}
      aria-busy={isSending || undefined}
      inert={isExpired || undefined}
      data-testid="approval-card"
      data-approval-id={approval.id}
      data-approval-state={approval.state}
      data-tier={tier}
      data-expired={isExpired ? "true" : undefined}
      data-active={active ? "true" : "false"}
      onPointerDown={onActivate}
    >
      <Card className="approval-card gap-3" data-expired={isExpired ? "true" : undefined}>
        <Card.Header className="flex-row items-center gap-2">
          <Avatar size="sm">
            <Avatar.Fallback>{agentMono}</Avatar.Fallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col">
            <Card.Title className="truncate">{cardLabel}</Card.Title>
            <span className="text-caption text-muted truncate font-mono" data-testid="approval-change-id">
              {changeId}
            </span>
          </div>
          <span className="ml-auto flex flex-none items-center gap-1.5">
            {approval.state === "expired" ? (
              <StatusIndicator
                status="approval.expired"
                placement="label"
                {...(expiredReason !== undefined ? { reason: expiredReason } : {})}
              />
            ) : approval.state === "delivery_failed" ? (
              <StatusIndicator
                status="approval.delivery_failed"
                placement="label"
                {...(failedReason !== undefined ? { reason: failedReason } : {})}
              />
            ) : (
              <StatusIndicator
                status={statusKey}
                placement="label"
                {...(sinceMs !== undefined ? { since: sinceMs } : {})}
              />
            )}
            <RiskChip risk={primaryRisk} />
            <time className="text-caption text-muted flex-none whitespace-nowrap tabular-nums">{displayTime}</time>
          </span>
        </Card.Header>

        <Card.Content className="gap-1.5" id={summaryDescId}>
          <span className="sr-only">{riskWord}</span>
          <code
            className="approval-card__command bg-surface-secondary text-code rounded-lg px-2.5 py-1.5 font-mono"
            data-testid="approval-action-preview"
          >
            {actionPreview}
          </code>
          <Card.Description>{impactLine}</Card.Description>
          {isNetwork && (
            <p className="text-caption text-muted m-0" data-testid="approval-network-note">
              本次授权仅覆盖目标 {actionPreview}，不放行其他地址。
            </p>
          )}
          {widening && projection.requestedItems !== undefined && projection.requestedItems.length > 0 && (
            <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-ui" data-testid="approval-widening-items">
              {projection.requestedItems.map((item) => (
                <li key={item} className="font-mono text-caption">
                  {item}
                </li>
              ))}
            </ul>
          )}
        </Card.Content>

        <Card.Footer className="flex-col items-stretch gap-3">
          {isExpired ? (
            <div
              className="flex items-center justify-between gap-2 text-caption text-muted"
              data-testid="approval-expired-footer"
            >
              <StatusIndicator
                status="approval.expired"
                placement="row"
                {...(expiredReason !== undefined ? { reason: expiredReason } : {})}
              />
              <time className="tabular-nums">{displayTime}</time>
            </div>
          ) : isDeliveryFailed ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div role="alert" className="min-w-0 flex-1 text-ui" data-testid="approval-delivery-alert">
                <StatusIndicator
                  status="approval.delivery_failed"
                  placement="row"
                  {...(failedReason !== undefined ? { reason: failedReason } : {})}
                />
              </div>
              {stale ? (
                <StaleAction label="重试" reason={staleReason} variant="primary" testId="approval-retry" />
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  className="min-h-[28px]"
                  data-testid="approval-retry"
                  onPress={issueResend}
                >
                  重试
                  {active && <KeyHint keys={["command", "enter"]} light />}
                </Button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {stale ? (
                <>
                  <StaleAction
                    label="允许一次"
                    reason={staleReason}
                    variant={tier === 3 ? "danger-soft" : "primary"}
                    testId="approval-allow-once"
                  />
                  {canAllowForTask && (
                    <StaleAction
                      label="本任务内允许"
                      reason={staleReason}
                      variant="tertiary"
                      testId="approval-allow-for-task"
                    />
                  )}
                  <StaleAction label="拒绝" reason={staleReason} variant="tertiary" testId="approval-deny" />
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant={tier === 3 ? "danger-soft" : "primary"}
                    className="min-h-[28px]"
                    isDisabled={isSending && activeDecision !== "allow_once"}
                    aria-busy={isSending && activeDecision === "allow_once" ? true : undefined}
                    data-testid="approval-allow-once"
                    onPress={() => issueDecision("allow_once")}
                  >
                    {isSending && activeDecision === "allow_once" && (
                      <StatusIndicator
                        status="approval.sending"
                        placement="icon"
                        {...(sinceMs !== undefined ? { since: sinceMs } : {})}
                      />
                    )}
                    允许一次
                    {!isSending && active && <KeyHint keys={["command", "enter"]} light={tier !== 3} />}
                  </Button>

                  {canAllowForTask && (
                    <Button
                      size="sm"
                      variant="tertiary"
                      className="min-h-[28px]"
                      isDisabled={isSending && activeDecision !== "allow_for_task"}
                      aria-busy={isSending && activeDecision === "allow_for_task" ? true : undefined}
                      data-testid="approval-allow-for-task"
                      onPress={() => issueDecision("allow_for_task")}
                    >
                      {isSending && activeDecision === "allow_for_task" && (
                        <StatusIndicator
                          status="approval.sending"
                          placement="icon"
                          {...(sinceMs !== undefined ? { since: sinceMs } : {})}
                        />
                      )}
                      本任务内允许
                      {!isSending && active && <KeyHint keys={["option", "command", "enter"]} />}
                    </Button>
                  )}

                  <Button
                    size="sm"
                    variant="tertiary"
                    className="min-h-[28px]"
                    isDisabled={isSending && activeDecision !== "deny"}
                    aria-busy={isSending && activeDecision === "deny" ? true : undefined}
                    data-testid="approval-deny"
                    onPress={() => issueDecision("deny", noteText)}
                  >
                    {isSending && activeDecision === "deny" && (
                      <StatusIndicator
                        status="approval.sending"
                        placement="icon"
                        {...(sinceMs !== undefined ? { since: sinceMs } : {})}
                      />
                    )}
                    拒绝
                    {!isSending && active && <KeyHint keys={["command", "delete"]} />}
                  </Button>
                </>
              )}

              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                className="ml-auto min-h-[28px] min-w-[28px]"
                aria-label="详情"
                aria-expanded={expanded}
                aria-controls={detailsId}
                isDisabled={isSending}
                data-testid="approval-toggle-details"
                onPress={() => setExpanded(!expanded)}
              >
                <Icon name={expanded ? "chevron-up" : "chevron-down"} />
              </Button>
            </div>
          )}

          {isSending && (
            <div className="text-caption text-muted flex items-center gap-2" data-testid="approval-sending-status">
              <StatusIndicator
                status="approval.sending"
                placement="label"
                {...(sinceMs !== undefined ? { since: sinceMs } : {})}
              />
            </div>
          )}

          {expanded && !isExpired && (
            <div id={detailsId} className="flex flex-col gap-3" data-testid="approval-details">
              <Separator />
              <ul className="m-0 flex list-none flex-col gap-2 p-0 text-ui" data-testid="approval-reasons">
                {(approval.risks.length > 0 ? approval.risks : (["scope"] as const)).map((risk) => (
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
                  disabled={isSending || stale}
                  data-testid="approval-note-input"
                  onChange={(e) => setNoteText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      issueDecision("deny", noteText);
                    }
                  }}
                  fullWidth
                />
              )}
            </div>
          )}
        </Card.Footer>
      </Card>
    </article>
  );
}
