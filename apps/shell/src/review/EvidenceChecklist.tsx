import { Button, Checkbox } from "@heroui/react";
import { useState } from "react";

import { Icon } from "../icons/Icon.tsx";
import { formatDuration, StatusIndicator } from "../status/index.ts";
import {
  checklistKindBadgeLabel,
  shortSha,
  tamperFlagConfirmationId,
  tamperFlagLabel,
  type EvidenceCheckItem,
  type ReviewEvidenceBundle,
} from "./types.ts";

import "./review.css";

export interface EvidenceChecklistProps {
  readonly bundle: ReviewEvidenceBundle | null;
  readonly confirmedIds: ReadonlySet<string>;
  readonly onToggleConfirm?: (itemId: string, confirmed: boolean) => void;
  readonly locked?: boolean;
  readonly evidenceError?: { readonly message: string; readonly nextStep: string } | null;
}

function CheckResultIndicator({ result }: { readonly result: EvidenceCheckItem["result"] }) {
  if (result === "pass") return <StatusIndicator status="step.done" placement="label" />;
  if (result === "fail" || result === "infra_error") return <StatusIndicator status="step.failed" placement="label" />;
  return <span className="text-caption text-muted">未运行</span>;
}

function CheckCommandRow({ item }: { readonly item: EvidenceCheckItem }) {
  const [open, setOpen] = useState(item.result === "fail");
  const commandText = item.argv !== undefined && item.argv.length > 0 ? item.argv.join(" ") : item.id;
  const hasTail = item.tail !== undefined && item.tail.length > 0;

  return (
    <li className="flex flex-col gap-2 px-4 py-3" data-testid="evidence-check-row" data-check-result={item.result}>
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {item.taskRef !== undefined && <span className="text-ui font-medium">{item.taskRef}</span>}
          <code className="text-caption text-muted min-w-0 truncate font-mono" title={commandText}>
            {commandText}
          </code>
          <div className="text-caption text-muted flex flex-wrap items-center gap-3 tabular-nums">
            {item.exitCode !== undefined && <span>退出码 {item.exitCode}</span>}
            {item.durationMs !== undefined && <span>{formatDuration(item.durationMs)}</span>}
          </div>
        </div>
        <div className="flex flex-none items-center gap-2">
          <CheckResultIndicator result={item.result} />
          {hasTail && (
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              className="min-h-[28px] min-w-[28px]"
              aria-label={open ? "收起输出" : "展开输出"}
              aria-expanded={open}
              data-testid={`check-tail-toggle-${item.id}`}
              onPress={() => setOpen((v) => !v)}
            >
              <Icon name={open ? "chevron-up" : "chevron-down"} />
            </Button>
          )}
        </div>
      </div>

      {open && hasTail && (
        <pre
          className="bg-surface-secondary text-code m-0 overflow-x-auto rounded-lg px-3 py-2 font-mono"
          data-testid={`check-tail-${item.id}`}
        >
          {item.tail}
        </pre>
      )}
    </li>
  );
}

export function EvidenceChecklist({
  bundle,
  confirmedIds,
  onToggleConfirm,
  locked = false,
  evidenceError = null,
}: EvidenceChecklistProps) {
  if (evidenceError !== null) {
    return (
      <div
        role="alert"
        className="bg-surface shadow-surface flex flex-col gap-2 rounded-xl px-4 py-3"
        data-testid="evidence-partial-error"
      >
        <p className="text-ui m-0">{evidenceError.message}</p>
        <p className="text-caption text-muted m-0">{evidenceError.nextStep}</p>
      </div>
    );
  }

  if (bundle === null) {
    return null;
  }

  const { evidence, deniedCounts, fixRounds } = bundle;
  const { candidate } = evidence;

  return (
    <div className="review-checkbox-ink flex flex-col gap-5" data-testid="evidence-bundle">
      <section
        className="bg-surface shadow-surface flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-4 py-3 text-caption text-muted"
        aria-label="证据绑定信息"
        data-testid="evidence-binding"
      >
        <span className="font-mono" title={candidate.candidateSha} aria-label={`候选提交 ${candidate.candidateSha}`}>
          候选 {shortSha(candidate.candidateSha)}
        </span>
        <span className="font-mono" title={candidate.headSha} aria-label={`当前提交 ${candidate.headSha}`}>
          头部 {shortSha(candidate.headSha)}
        </span>
        <span className="font-mono" title={candidate.targetSha} aria-label={`目标提交 ${candidate.targetSha}`}>
          目标 {shortSha(candidate.targetSha)}
        </span>
        <span data-testid="evidence-ignored-reused">
          {evidence.ignoredFilesReused ? "已复用忽略文件" : "未复用忽略文件"}
        </span>
        {deniedCounts !== undefined && (
          <span className="tabular-nums" data-testid="evidence-denied-counts">
            拦截路径 {deniedCounts.paths} 处 · 拦截主机 {deniedCounts.hosts} 处
          </span>
        )}
        <span className="tabular-nums" data-testid="evidence-fix-rounds">
          自动修复 {fixRounds.used}/{fixRounds.max} 轮
        </span>
      </section>

      {evidence.flags.length > 0 && (
        <section className="flex flex-col gap-2" aria-label="完整性风险提示" data-testid="evidence-tamper-flags">
          <h3 className="text-caption text-muted m-0 px-1 font-medium">
            完整性检查发现 {evidence.flags.length} 项提醒
          </h3>
          <div className="bg-surface shadow-surface overflow-hidden rounded-xl">
            <ul className="review-rows m-0 list-none p-0">
              {evidence.flags.map((flag, idx) => {
                const confirmId = tamperFlagConfirmationId(idx, flag.kind);
                const label = tamperFlagLabel(flag.kind);
                const checked = confirmedIds.has(confirmId);
                return (
                  <li
                    key={confirmId}
                    className="flex items-start gap-3 px-4 py-3"
                    data-testid="evidence-tamper-flag-row"
                    data-flag-kind={flag.kind}
                  >
                    <StatusIndicator status="step.failed" placement="icon" />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-ui font-medium">{label}</span>
                      <span className="text-caption text-muted">{flag.detail}</span>
                    </div>
                    <Checkbox
                      isSelected={checked}
                      isDisabled={locked}
                      onChange={(v) => onToggleConfirm?.(confirmId, v)}
                      aria-label={`${label}，已确认`}
                      data-testid={`confirm-flag-${idx}`}
                    >
                      <Checkbox.Content>
                        <Checkbox.Control>
                          <Checkbox.Indicator />
                        </Checkbox.Control>
                        <span className="text-ui">已确认</span>
                      </Checkbox.Content>
                    </Checkbox>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}

      {evidence.checks.length > 0 && (
        <section className="flex flex-col gap-2" aria-label="验证命令结果" data-testid="evidence-checks">
          <h3 className="text-caption text-muted m-0 px-1 font-medium">验证命令</h3>
          <div className="bg-surface shadow-surface overflow-hidden rounded-xl">
            <ul className="review-rows m-0 list-none p-0">
              {evidence.checks.map((item) => (
                <CheckCommandRow key={item.id} item={item} />
              ))}
            </ul>
          </div>
        </section>
      )}

      {evidence.checklist.length > 0 && (
        <section className="flex flex-col gap-2" aria-label="需你确认的清单" data-testid="evidence-owner-checklist">
          <h3 className="text-caption text-muted m-0 px-1 font-medium">需你确认</h3>
          <div className="bg-surface shadow-surface overflow-hidden rounded-xl">
            <ul className="review-rows m-0 list-none p-0">
              {evidence.checklist.map((item) => {
                const checked = confirmedIds.has(item.id);
                const badge = checklistKindBadgeLabel(item.kind);
                return (
                  <li
                    key={item.id}
                    className="flex items-start gap-3 px-4 py-3"
                    data-testid="evidence-checklist-row"
                    data-checklist-kind={item.kind}
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-ui">{item.text}</span>
                      <span className="text-caption text-muted flex flex-wrap items-center gap-2">
                        <span className="bg-default text-foreground inline-flex items-center rounded-md px-1.5 font-medium">
                          {badge}
                        </span>
                        {item.kind === "needs_owner_review" && <span>没有可执行的验证命令；默认检查已运行</span>}
                      </span>
                    </div>
                    <Checkbox
                      isSelected={checked}
                      isDisabled={locked}
                      onChange={(v) => onToggleConfirm?.(item.id, v)}
                      aria-label={`${item.text}，已确认`}
                      data-testid={`confirm-item-${item.id}`}
                    >
                      <Checkbox.Content>
                        <Checkbox.Control>
                          <Checkbox.Indicator />
                        </Checkbox.Control>
                        <span className="text-ui">已确认</span>
                      </Checkbox.Content>
                    </Checkbox>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
