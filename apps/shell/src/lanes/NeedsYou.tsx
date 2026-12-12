import { Button } from "@heroui/react";
import { useMemo, type ReactNode } from "react";

import { EmptyPoem } from "../app/EmptyPoem.tsx";
import { StaleActionButton } from "../app/StaleActionButton.tsx";
import type { VisibleSubjectsRegistry } from "../app/visible-subjects.ts";
import { formatClockHm } from "../approval/types.ts";
import { Icon } from "../icons/Icon.tsx";
import { CountBadge } from "../status/Counts.tsx";
import { labelOf, StatusIndicator } from "../status/index.ts";
import {
  attentionKindRank,
  routeFor,
  useRegisterVisibleSubjects,
  visibleSubjectsForAttention,
  type AttentionProjectionRow,
  type WorkSurfaceRoute,
} from "./routing.ts";

import "./lanes.css";

export const NEEDS_YOU_EMPTY_POEM = "闲坐小窗读周易，不知春去几多时。";
export const NEEDS_YOU_EMPTY_SOURCE = "叶采《暮春即事》";

export interface NeedsYouProps {
  readonly items: readonly AttentionProjectionRow[];
  /** Authoritative needs-you count from the core CounterRow (never computed from items.length). */
  readonly coreCount: number;
  readonly stale?: boolean;
  readonly visibleSubjects?: VisibleSubjectsRegistry;
  readonly renderApprovalCard?: (item: AttentionProjectionRow) => ReactNode;
  readonly renderQuestionCard?: (item: AttentionProjectionRow) => ReactNode;
  readonly onOpenRoute: (route: WorkSurfaceRoute) => void;
}

function actionLabelForAttention(kind: AttentionProjectionRow["kind"]): string {
  switch (kind) {
    case "approval":
      return "审批";
    case "question":
    case "blocked":
      return "回答";
    case "review":
      return "验收";
    case "merge":
    case "unknown_outcome":
    case "credential":
    case "source":
    default:
      return "查看";
  }
}

function statusIndicatorForAttention(item: AttentionProjectionRow) {
  if (item.state === "superseded") {
    return <StatusIndicator status="approval.superseded" placement="label" />;
  }
  switch (item.kind) {
    case "approval":
      return <StatusIndicator status="approval.pending" placement="label" />;
    case "question":
      return <StatusIndicator status="question.pending" placement="label" />;
    case "blocked":
      return <StatusIndicator status="task.blocked" placement="row" reason="task.blocked.owner_input" />;
    case "review":
      return <StatusIndicator status="task.awaiting_review" placement="label" />;
    case "merge":
      return <StatusIndicator status="task.awaiting_merge" placement="label" />;
    case "unknown_outcome":
      return <StatusIndicator status="task.outcome_unknown" placement="label" />;
    case "credential":
      return <StatusIndicator status="credential.invalid" placement="label" />;
    case "source":
    default:
      return <StatusIndicator status="source.auth_expired" placement="label" />;
  }
}

export function NeedsYou({
  items,
  coreCount,
  stale = false,
  visibleSubjects,
  renderApprovalCard,
  renderQuestionCard,
  onOpenRoute,
}: NeedsYouProps) {
  const ordered = useMemo(
    () =>
      [...items].toSorted(
        (a, b) => attentionKindRank(a.kind) - attentionKindRank(b.kind) || Date.parse(a.since) - Date.parse(b.since),
      ),
    [items],
  );

  const subjects = useMemo(() => visibleSubjectsForAttention(ordered), [ordered]);
  useRegisterVisibleSubjects(visibleSubjects, subjects);

  const sectionTitle = labelOf("bot.needs_owner");
  const staleReason = `${labelOf("core.disconnected")}，暂时无法操作`;

  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4 px-6 py-6" data-testid="needs-you-section">
      <header className="flex items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-2.5">
          <CountBadge counter="unread" n={stale ? 0 : coreCount}>
            <span className="flex items-center" aria-hidden="true">
              <Icon name="inbox" size={20} />
            </span>
          </CountBadge>
          <h2 className="text-title m-0">{sectionTitle}</h2>
        </div>
        {!stale && coreCount > 0 && (
          <span className="text-caption text-muted tabular-nums" data-testid="needs-you-core-count">
            {coreCount} 项
          </span>
        )}
      </header>

      {coreCount === 0 && ordered.length === 0 ? (
        <EmptyPoem line={NEEDS_YOU_EMPTY_POEM} source={NEEDS_YOU_EMPTY_SOURCE} />
      ) : (
        <ol className="m-0 flex list-none flex-col gap-3 p-0" aria-label={sectionTitle}>
          {ordered.map((item) => {
            const route = routeFor(item);
            if (item.kind === "approval" && renderApprovalCard !== undefined) {
              return (
                <li key={item.id} data-testid="needs-you-item" data-attention-kind={item.kind}>
                  {renderApprovalCard(item)}
                </li>
              );
            }
            if ((item.kind === "question" || item.kind === "blocked") && renderQuestionCard !== undefined) {
              return (
                <li key={item.id} data-testid="needs-you-item" data-attention-kind={item.kind}>
                  {renderQuestionCard(item)}
                </li>
              );
            }
            const actionLabel = actionLabelForAttention(item.kind);
            const isSuperseded = item.state === "superseded";
            return (
              <li
                key={item.id}
                className="bg-surface shadow-surface flex items-center gap-3 rounded-xl px-4 py-3"
                data-testid="needs-you-item"
                data-attention-id={item.id}
                data-attention-kind={item.kind}
                data-attention-state={item.state}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    {statusIndicatorForAttention(item)}
                    <time className="text-caption text-muted tabular-nums">{formatClockHm(item.since)}</time>
                  </div>
                  <p className="text-ui m-0 min-w-0 truncate">{item.question}</p>
                </div>
                {!isSuperseded &&
                  (stale ? (
                    <StaleActionButton
                      label={actionLabel}
                      stale
                      staleReason={staleReason}
                      testId={`needs-action-${item.id}`}
                      onPress={() => undefined}
                    />
                  ) : (
                    <Button
                      size="sm"
                      variant="tertiary"
                      className="min-h-[28px]"
                      data-testid={`needs-action-${item.id}`}
                      onPress={() => onOpenRoute(route)}
                    >
                      {actionLabel}
                    </Button>
                  ))}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
