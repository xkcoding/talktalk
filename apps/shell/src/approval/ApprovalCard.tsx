import { Avatar, Button, Card } from "@heroui/react";
import { useId, useRef, useState } from "react";

import { Icon } from "../icons/Icon.tsx";
import { labelOf, RISKS } from "../status/registry.ts";
import { RiskChip } from "../status/RiskChip.tsx";
import { StatusIndicator } from "../status/StatusIndicator.tsx";
import { ApprovalDetails, ApprovalReceipt, formatGrantDetails, KeyHint, StaleAction } from "./ApprovalCardParts.tsx";
import { isRefusedOutcome, reconcileApprovalDraft, resolveApprovalOwnerAction } from "./controller.ts";
import {
  offeredApprovalActions,
  approvalReasonCode,
  approvalStatusKey,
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
} from "./types.ts";

import "./approval.css";

export interface ApprovalCardProps {
  readonly projection: ApprovalCardProjection;
  /** May return the command outcome; a refused outcome unlocks the chosen decision. */
  readonly onCommand: (command: ApprovalCommand) => unknown;
  readonly stale?: boolean;
  readonly active?: boolean;
  readonly defaultExpanded?: boolean;
  readonly expanded?: boolean;
  readonly onExpandedChange?: (expanded: boolean) => void;
  /**
   * Set by an owner of the decision (the queue): the decision it sent and is waiting on. When
   * `decisionOwned` is true the card keeps no choice of its own and shows only this one.
   */
  readonly pendingDecision?: Tier12Decision;
  /** The parent records and clears the sent decision (round 3 #1: one authoritative state). */
  readonly decisionOwned?: boolean;
  readonly busy?: boolean;
  readonly cardRef?: (el: HTMLElement | null) => void;
  readonly onActivate?: () => void;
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
  decisionOwned = false,
  busy = false,
  cardRef,
  onActivate,
}: ApprovalCardProps) {
  const { approval, agentName, agentMono, laneLabel, changeId, impactLine } = projection;
  const [draft, setDraft] = useState(() => ({
    state: approval.state,
    note: "",
    expanded: defaultExpanded,
  }));
  // Standalone cards remember their own sent decision; a card whose parent owns it keeps none.
  const [ownChoice, setOwnChoice] = useState<Tier12Decision | undefined>(undefined);
  const chosenDecision = decisionOwned ? undefined : ownChoice;
  const setChosenDecision = (decision: Tier12Decision | undefined) => {
    if (!decisionOwned) setOwnChoice(decision);
  };
  const detailsId = useId();
  const summaryDescId = useId();
  const noteInputRef = useRef<HTMLInputElement>(null);

  if (draft.state !== approval.state) {
    setDraft(reconcileApprovalDraft(draft, approval.state));
  }

  const expanded = controlledExpanded ?? draft.expanded;
  const noteText = draft.note;
  const setNoteText = (note: string) => setDraft((prev) => ({ ...prev, note }));
  const setExpanded = (next: boolean) => {
    if (controlledExpanded === undefined) setDraft((prev) => ({ ...prev, expanded: next }));
    onExpandedChange?.(next);
  };

  if (isApprovalReceiptState(approval.state) || approval.state === "superseded") {
    return <ApprovalReceipt projection={projection} {...(cardRef !== undefined ? { cardRef } : {})} />;
  }

  const tier = effectiveApprovalTier(approval);
  // The decisions the core offered, kept visible while one of them is sending.
  const offered = offeredApprovalActions({ ...approval, state: "pending" });
  const canAllowOnce = offered.includes("allow_once");
  const canAllowForTask = offered.includes("allow_for_task");
  const canDeny = offered.includes("deny");
  const isNetwork = approval.action.kind === "network";
  const widening = isPermissionWidening(approval);
  const statusKey = approvalStatusKey(approval.state);
  const sinceMs = parseTimestampMs(approval.since);
  const actionPreview = formatApprovalActionPreview(approval.action);
  const displayTime = formatClockHm(projection.resolvedAt ?? approval.since);
  const primaryRisk = primaryRiskOf(approval.risks);
  const cardLabel = `${agentName} › ${laneLabel}`;
  const staleReason = `${labelOf("core.disconnected")}，当前无法确认状态`;

  const isExpired = approval.state === "expired";
  const isSending = approval.state === "sending";
  // A chosen decision locks the card until the projection moves on or the command is refused.
  const locked = chosenDecision !== undefined && approval.state === "pending";
  const isBusy = isSending || busy || locked;
  const isDeliveryFailed = approval.state === "delivery_failed";
  const activeDecision = pendingDecision ?? chosenDecision ?? approval.decision;
  const grantText = canAllowForTask ? formatGrantDetails(projection) : null;
  const riskWord = RISKS[primaryRisk].label;
  const expiredReason = approvalReasonCode("expired", approval.reason);
  const failedReason = approvalReasonCode("delivery_failed", approval.reason);

  const issueDecision = (decision: Tier12Decision, noteOverride?: string) => {
    const cmd = resolveApprovalOwnerAction(projection, decision, {
      stale,
      busy: isBusy,
      ...(noteOverride !== undefined ? { note: noteOverride } : {}),
    });
    if (cmd === null) return;
    setChosenDecision(decision);
    const settle = async () => {
      if (isRefusedOutcome(await onCommand(cmd))) setChosenDecision(undefined);
    };
    void settle();
  };

  const issueResend = () => {
    const cmd = resolveApprovalOwnerAction(projection, "resend", { stale, busy: isBusy });
    if (cmd === null) return;
    onCommand(cmd);
  };

  return (
    <article
      ref={cardRef}
      aria-label={cardLabel}
      aria-describedby={summaryDescId}
      aria-busy={isBusy || undefined}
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
                  {canAllowOnce && (
                    <StaleAction
                      label="允许一次"
                      reason={staleReason}
                      variant={tier === 3 ? "danger-soft" : "primary"}
                      testId="approval-allow-once"
                    />
                  )}
                  {canAllowForTask && (
                    <StaleAction
                      label="本任务内允许"
                      reason={staleReason}
                      variant="tertiary"
                      testId="approval-allow-for-task"
                    />
                  )}
                  {canDeny && (
                    <StaleAction label="拒绝" reason={staleReason} variant="tertiary" testId="approval-deny" />
                  )}
                </>
              ) : (
                <>
                  {canAllowOnce && (
                    <Button
                      size="sm"
                      variant={tier === 3 ? "danger-soft" : "primary"}
                      className="min-h-[28px]"
                      isDisabled={isBusy && activeDecision !== "allow_once"}
                      isPending={isBusy && activeDecision === "allow_once"}
                      data-busy={isBusy && activeDecision === "allow_once" ? "true" : undefined}
                      data-testid="approval-allow-once"
                      onPress={() => issueDecision("allow_once")}
                    >
                      {isBusy && activeDecision === "allow_once" && (
                        <StatusIndicator
                          status="approval.sending"
                          placement="icon"
                          {...(sinceMs !== undefined ? { since: sinceMs } : {})}
                        />
                      )}
                      允许一次
                      {!isBusy && active && <KeyHint keys={["command", "enter"]} light={tier !== 3} />}
                    </Button>
                  )}
                  {canAllowForTask && (
                    <Button
                      size="sm"
                      variant="tertiary"
                      className="min-h-[28px]"
                      isDisabled={isBusy && activeDecision !== "allow_for_task"}
                      isPending={isBusy && activeDecision === "allow_for_task"}
                      data-busy={isBusy && activeDecision === "allow_for_task" ? "true" : undefined}
                      data-testid="approval-allow-for-task"
                      onPress={() => issueDecision("allow_for_task")}
                    >
                      {isBusy && activeDecision === "allow_for_task" && (
                        <StatusIndicator
                          status="approval.sending"
                          placement="icon"
                          {...(sinceMs !== undefined ? { since: sinceMs } : {})}
                        />
                      )}
                      本任务内允许
                      {!isBusy && active && <KeyHint keys={["option", "command", "enter"]} />}
                    </Button>
                  )}
                  {canDeny && (
                    <Button
                      size="sm"
                      variant="tertiary"
                      className="min-h-[28px]"
                      isDisabled={isBusy && activeDecision !== "deny"}
                      isPending={isBusy && activeDecision === "deny"}
                      data-busy={isBusy && activeDecision === "deny" ? "true" : undefined}
                      data-testid="approval-deny"
                      onPress={() => issueDecision("deny", noteText)}
                    >
                      {isBusy && activeDecision === "deny" && (
                        <StatusIndicator
                          status="approval.sending"
                          placement="icon"
                          {...(sinceMs !== undefined ? { since: sinceMs } : {})}
                        />
                      )}
                      拒绝
                      {!isBusy && active && <KeyHint keys={["command", "delete"]} />}
                    </Button>
                  )}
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
                isDisabled={isBusy}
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
            <ApprovalDetails
              detailsId={detailsId}
              projection={projection}
              grantText={grantText}
              noteText={noteText}
              onNoteChange={setNoteText}
              onDenyWithNote={() => issueDecision("deny", noteText)}
              noteInputRef={noteInputRef}
              isBusy={isBusy}
              stale={stale}
              isDeliveryFailed={isDeliveryFailed}
            />
          )}
        </Card.Footer>
      </Card>
    </article>
  );
}
