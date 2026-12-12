import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { labelOf, specOf } from "../status/registry.ts";
import { RiskChip } from "../status/RiskChip.tsx";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { isRefusedOutcome, resolveApprovalOwnerAction } from "./controller.ts";
import { matchApprovalShortcut } from "./keyboard.ts";
import {
  allowsTaskScope,
  approvalStatusKey,
  formatApprovalActionPreview,
  isApprovalReceiptState,
  primaryRiskOf,
  type ApprovalCardProjection,
  type ApprovalCommand,
  type Tier12Decision,
} from "./types.ts";

import "./approval.css";

export interface ApprovalQueueProps {
  readonly items: readonly ApprovalCardProjection[];
  readonly onCommand: (command: ApprovalCommand) => unknown;
  readonly stale?: boolean;
  readonly busyIds?: ReadonlySet<string>;
  readonly pendingDecisions?: Readonly<Record<string, Tier12Decision>>;
}

function isOpenApproval(item: ApprovalCardProjection): boolean {
  const s = item.approval.state;
  return s === "pending" || s === "sending" || s === "delivery_failed";
}

function isTextInput(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

function isButtonOrLink(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.closest("button, a, input, textarea, select") !== null;
}

function announcementForState(item: ApprovalCardProjection): string {
  const key = approvalStatusKey(item.approval.state);
  const label = labelOf(key);
  return `${item.agentName}，${label}`;
}

export function ApprovalQueue({ items, onCommand, stale = false, busyIds, pendingDecisions }: ApprovalQueueProps) {
  // Deduplicate by attentionId so replay fixtures produce exactly one card per request (INV-APPROVAL-001).
  const deduped = useMemo(() => {
    const seen = new Set<string>();
    const out: ApprovalCardProjection[] = [];
    for (const item of items) {
      if (seen.has(item.attentionId)) continue;
      seen.add(item.attentionId);
      out.push(item);
    }
    return out;
  }, [items]);

  const openItems = useMemo(() => deduped.filter(isOpenApproval), [deduped]);
  const closedItems = useMemo(() => deduped.filter((item) => !isOpenApproval(item)), [deduped]);

  const [selectedId, setSelectedId] = useState<string | null>(() => openItems[0]?.approval.id ?? null);
  const [expandedById, setExpandedById] = useState<Readonly<Record<string, boolean>>>({});
  const [tracker, setTracker] = useState<{
    readonly states: Readonly<Record<string, string>>;
    readonly announcement: string;
    readonly prevActiveId: string | null;
    readonly focusTargetId: string | null;
    readonly focusSeq: number;
  }>(() => {
    const initialStates: Record<string, string> = {};
    for (const item of deduped) initialStates[item.approval.id] = item.approval.state;
    const pendingCount = openItems.filter((item) => item.approval.state === "pending").length;
    return {
      states: initialStates,
      announcement: pendingCount > 1 ? `${pendingCount} 个${labelOf("approval.pending")}` : "",
      prevActiveId: openItems[0]?.approval.id ?? null,
      focusTargetId: null,
      focusSeq: 0,
    };
  });

  // Decisions sent from the keyboard, locked like a click until the projection moves or the core refuses.
  const [keyDecisions, setKeyDecisions] = useState<Readonly<Record<string, Tier12Decision>>>({});
  const lockedDecision = (item: ApprovalCardProjection): Tier12Decision | undefined =>
    item.approval.state === "pending" ? keyDecisions[item.approval.id] : undefined;

  // One record of the decision sent for each request, whether by click or key: while it is pending
  // the card shows that decision and no other answer is sent (review round 2, #9).
  const sendFor = useCallback(
    (approvalId: string, cmd: ApprovalCommand): unknown => {
      if (cmd.kind !== "answer") return onCommand(cmd);
      setKeyDecisions((prev) => ({ ...prev, [approvalId]: cmd.decision }));
      const result = onCommand(cmd);
      const settle = async () => {
        if (!isRefusedOutcome(await result)) return;
        setKeyDecisions((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => key !== approvalId)));
      };
      void settle();
      return result;
    },
    [onCommand],
  );

  const activeItem = openItems.find((item) => item.approval.id === selectedId) ?? openItems[0] ?? null;
  const activeId = activeItem?.approval.id ?? null;
  const activeExpanded = activeId !== null ? (expandedById[activeId] ?? false) : false;

  const stateChanged =
    tracker.prevActiveId !== activeId ||
    deduped.some((item) => tracker.states[item.approval.id] !== item.approval.state);
  if (stateChanged) {
    const nextStates: Record<string, string> = {};
    let nextAnnouncement = tracker.announcement;
    for (const item of deduped) {
      const prev = tracker.states[item.approval.id];
      if (prev !== undefined && prev !== item.approval.state) {
        nextAnnouncement = announcementForState(item);
      }
      nextStates[item.approval.id] = item.approval.state;
    }
    let focusTargetId: string | null = null;
    if (tracker.prevActiveId !== null && tracker.prevActiveId !== activeId) {
      const prevItem = deduped.find((it) => it.approval.id === tracker.prevActiveId);
      if (prevItem !== undefined && isApprovalReceiptState(prevItem.approval.state)) {
        focusTargetId = activeId ?? tracker.prevActiveId;
      }
    }
    setTracker({
      states: nextStates,
      announcement: nextAnnouncement,
      prevActiveId: activeId,
      focusTargetId,
      focusSeq: focusTargetId !== null ? tracker.focusSeq + 1 : tracker.focusSeq,
    });
  }

  const announcement = tracker.announcement;
  const focusTargetId = tracker.focusTargetId;
  const focusSeq = tracker.focusSeq;
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusTargetId === null || focusSeq === 0) return;
    const root = containerRef.current;
    if (root === null) return;
    const nextTarget = root.querySelector<HTMLElement>(`[data-approval-id="${focusTargetId}"]`);
    if (nextTarget === null) return;
    const focusable = nextTarget.querySelector<HTMLElement>('button:not([disabled]), [tabindex]:not([tabindex="-1"])');
    if (focusable !== null) {
      focusable.focus();
    } else {
      nextTarget.focus();
    }
  }, [focusTargetId, focusSeq]);

  useEffect(() => {
    if (activeItem === null) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      // ↑ ↓ work with focus anywhere in the queue (or nothing focused). Every other shortcut acts on
      // the active card only: focus on a peek or a receipt is not consent for the active request.
      const target = event.target;
      const nothingFocused = target === null || target === document.body || target === document.documentElement;
      const root = containerRef.current;
      const activeSlot = root?.querySelector('[data-testid="approval-active-slot"]') ?? null;
      const inQueue = nothingFocused || (root !== null && target instanceof Node && root.contains(target));
      const onActiveCard =
        nothingFocused || (activeSlot !== null && target instanceof Node && activeSlot.contains(target));
      if (!inQueue) return;

      const typing = isTextInput(target);
      const action = matchApprovalShortcut(event, {
        typing,
        onInteractiveControl: isButtonOrLink(target),
        canAllowForTask: allowsTaskScope(activeItem.approval),
      });
      if (action === null) return;
      if (action !== "queue_prev" && action !== "queue_next" && !onActiveCard) return;

      if (action === "escape") {
        if (typing && target instanceof HTMLElement) {
          event.preventDefault();
          target.blur();
          containerRef.current?.querySelector<HTMLElement>('[data-testid="approval-active-slot"]')?.focus();
          return;
        }
        if (activeExpanded) {
          event.preventDefault();
          setExpandedById((prev) => ({ ...prev, [activeItem.approval.id]: false }));
        }
        return;
      }

      if (action === "toggle_details") {
        event.preventDefault();
        setExpandedById((prev) => ({ ...prev, [activeItem.approval.id]: !activeExpanded }));
        return;
      }

      if (action === "queue_prev" || action === "queue_next") {
        if (openItems.length <= 1) return;
        event.preventDefault();
        const idx = openItems.findIndex((item) => item.approval.id === activeItem.approval.id);
        const delta = action === "queue_next" ? 1 : -1;
        const nextIdx = (idx + delta + openItems.length) % openItems.length;
        const nextItem = openItems[nextIdx];
        if (nextItem !== undefined) {
          setSelectedId(nextItem.approval.id);
        }
        return;
      }

      if (stale) return;
      const keyLocked = activeItem.approval.state === "pending" && keyDecisions[activeItem.approval.id] !== undefined;
      const isBusy = (busyIds?.has(activeItem.approval.id) ?? false) || keyLocked;
      const send = (cmd: ApprovalCommand) => {
        event.preventDefault();
        return sendFor(activeItem.approval.id, cmd);
      };
      if (action === "allow_once_or_retry") {
        const kind = activeItem.approval.state === "delivery_failed" ? "resend" : "allow_once";
        const cmd = resolveApprovalOwnerAction(activeItem, kind, { stale, busy: isBusy });
        if (cmd !== null) send(cmd);
        return;
      }
      if (action === "allow_for_task") {
        const cmd = resolveApprovalOwnerAction(activeItem, "allow_for_task", { stale, busy: isBusy });
        if (cmd !== null) send(cmd);
        return;
      }
      if (action === "deny") {
        const cmd = resolveApprovalOwnerAction(activeItem, "deny", { stale, busy: isBusy });
        if (cmd !== null) send(cmd);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeItem, activeExpanded, openItems, stale, busyIds, keyDecisions, sendFor]);

  const activePending =
    activeItem === null ? undefined : (pendingDecisions?.[activeItem.approval.id] ?? lockedDecision(activeItem));
  const pendingCount = openItems.filter((item) => item.approval.state === "pending").length;
  const queueHeader = pendingCount > 1 ? `${pendingCount} 个${labelOf("approval.pending")}` : null;
  const sendingSlowWord = specOf("approval.sending").after?.label;

  return (
    <div
      ref={containerRef}
      className="approval-queue"
      data-testid="approval-queue"
      data-pending-count={pendingCount}
      data-slow-word={sendingSlowWord}
    >
      <output aria-live="polite" aria-atomic="true" className="sr-only" data-testid="approval-live-region">
        {announcement}
      </output>

      {queueHeader !== null && (
        <p className="text-caption text-muted m-0 px-1 tabular-nums" data-testid="approval-queue-count">
          {queueHeader}
        </p>
      )}

      {closedItems.map((item) => (
        <ApprovalCard key={item.approval.id} projection={item} onCommand={onCommand} stale={stale} active={false} />
      ))}

      {activeItem !== null && (
        <div key={activeItem.approval.id} tabIndex={-1} data-testid="approval-active-slot">
          <ApprovalCard
            projection={activeItem}
            onCommand={(cmd) => sendFor(activeItem.approval.id, cmd)}
            decisionOwned
            stale={stale}
            active
            expanded={activeExpanded}
            onExpandedChange={(next) => setExpandedById((prev) => ({ ...prev, [activeItem.approval.id]: next }))}
            busy={(busyIds?.has(activeItem.approval.id) ?? false) || activePending !== undefined}
            {...(activePending !== undefined ? { pendingDecision: activePending } : {})}
          />
        </div>
      )}

      {openItems
        .filter((item) => item.approval.id !== activeId)
        .map((item, depth) => (
          <button
            key={item.approval.id}
            type="button"
            className="approval-queue__peek text-ui"
            data-testid="approval-peek"
            data-approval-id={item.approval.id}
            data-depth={depth + 1}
            onClick={() => setSelectedId(item.approval.id)}
          >
            <span className="flex-none font-medium">
              {item.agentName} › {item.laneLabel}
            </span>
            <code className="text-caption text-muted min-w-0 flex-1 truncate font-mono">
              {formatApprovalActionPreview(item.approval.action)}
            </code>
            <RiskChip risk={primaryRiskOf(item.approval.risks)} />
          </button>
        ))}
    </div>
  );
}
