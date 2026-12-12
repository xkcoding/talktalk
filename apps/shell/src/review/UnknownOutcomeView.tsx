import { Button } from "@heroui/react";
import type { CommandArgs } from "@talktalk/protocol";
import { useEffect, useId, useRef, useState } from "react";

import { Icon } from "../icons/Icon.tsx";
import type { TaskProjectionRow } from "../lanes/board-model.ts";
import { outcomeError, type SettingsOutcome } from "../settings/outcome.ts";
import { labelOf, StatusIndicator, type ReasonOf } from "../status/index.ts";

import "./review.css";
import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";
import { ModalDialog } from "./ModalDialog.tsx";

export async function submitResolveUnknown(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"task.resolveUnknown">,
): Promise<CommandOutcome> {
  return await client.issue("task.resolveUnknown", args);
}

export interface UnknownEvidenceAttachment {
  readonly confirmedFacts: readonly string[];
  readonly unconfirmedItems: readonly string[];
  readonly diffSummary?: string;
  readonly journalTail?: readonly string[];
}

function ResolveError({ text }: { readonly text: string }) {
  return (
    <p role="alert" data-testid="unknown-resolve-error" className="text-ui text-foreground m-0">
      核心拒绝了这次处理：{text}
    </p>
  );
}

export interface UnknownOutcomeViewProps {
  readonly task: TaskProjectionRow;
  readonly repoLabel: string;
  readonly agentName: string;
  readonly evidence: UnknownEvidenceAttachment;
  readonly stale?: boolean;
  readonly initialPanel?: "none" | "mark" | "redispatch";
  readonly onViewRecords?: () => void;
  /** Reports the core's refusal; the dialog then stays open and shows it. */
  readonly onResolve: (args: CommandArgs<"task.resolveUnknown">) => Promise<SettingsOutcome> | SettingsOutcome;
}

function unknownReasonFromTask(task: TaskProjectionRow): ReasonOf<"task.outcome_unknown"> | undefined {
  switch (task.reason) {
    case "lost_contact":
      return "task.outcome_unknown.lost_contact";
    case "lane_host_lost":
      return "task.outcome_unknown.lane_host_lost";
    case "verify_unclear":
      return "task.outcome_unknown.verify_unclear";
    case "archive_unconfirmed":
      return "task.outcome_unknown.archive_unconfirmed";
    case "setup_unconfirmed":
      return "task.outcome_unknown.setup_unconfirmed";
    default:
      return undefined;
  }
}

export function UnknownOutcomeView({
  task,
  repoLabel,
  agentName,
  evidence,
  stale = false,
  initialPanel = "none",
  onViewRecords,
  onResolve,
}: UnknownOutcomeViewProps) {
  const [panel, setPanel] = useState<"none" | "mark" | "redispatch">(initialPanel);
  const [markNote, setMarkNote] = useState("");
  const [showRecords, setShowRecords] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const cancelWrapRef = useRef<HTMLDivElement>(null);
  const markTitleId = useId();
  const markNoteId = useId();
  const redispatchTitleId = useId();
  const redispatchDescId = useId();

  useEffect(() => {
    if (panel === "none") return undefined;
    const cancelBtn = cancelWrapRef.current?.querySelector<HTMLButtonElement>("button");
    cancelBtn?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !inFlightRef.current) {
        event.preventDefault();
        setPanel("none");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [panel]);

  const reason = unknownReasonFromTask(task);
  const isArchiveUnconfirmed = task.reason === "archive_unconfirmed";
  const subjectLabel = task.changeId ?? task.id;
  const doneWord = labelOf("task.done");
  const failedWord = labelOf("task.failed");

  const runResolve = async (resolution: "done" | "failed" | "redispatch") => {
    if (stale || busy || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    try {
      const trimmed = markNote.trim();
      const error = outcomeError(
        await onResolve({
          taskId: task.id,
          resolution,
          ...(resolution !== "redispatch" && trimmed.length > 0 ? { note: trimmed } : {}),
        }),
      );
      setResolveError(error);
      if (error === null) setPanel("none");
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="未知结果处理"
      data-slot="unknown-outcome-view"
      data-reason={task.reason ?? ""}
      className="bg-surface border-separator flex flex-col gap-4 rounded-[var(--field-radius)] border p-4"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-title text-foreground m-0">{subjectLabel}</h2>
          <span className="text-caption text-muted">
            {repoLabel} · {agentName}
          </span>
        </div>
        <StatusIndicator status="task.outcome_unknown" {...(reason !== undefined ? { reason } : {})} placement="row" />
      </header>

      {isArchiveUnconfirmed && (
        <p
          data-slot="archive-kept-notice"
          className="bg-background border-separator text-ui text-foreground m-0 rounded-[var(--radius)] border px-3 py-2"
        >
          工作区已保留，不会自动清理；变更未推送，也未创建拉取请求。请核对记录后再由你决定结果。
        </p>
      )}

      {evidence.confirmedFacts.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-caption text-muted m-0 font-semibold">已确认</h3>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-ui text-foreground">
            {evidence.confirmedFacts.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        </div>
      )}

      {evidence.unconfirmedItems.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-caption text-muted m-0 font-semibold">无法确认</h3>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-ui text-foreground">
            {evidence.unconfirmedItems.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}

      {(evidence.diffSummary !== undefined || (evidence.journalTail?.length ?? 0) > 0) && (
        <div className="flex flex-col gap-2" data-slot="unknown-evidence">
          <h3 className="text-caption text-muted m-0 font-semibold">证据</h3>
          {evidence.diffSummary !== undefined && (
            <div className="text-caption text-foreground font-mono">{evidence.diffSummary}</div>
          )}
          {evidence.journalTail !== undefined && evidence.journalTail.length > 0 && (
            <pre
              data-slot="unknown-journal"
              data-expanded={showRecords ? "true" : "false"}
              className="bg-background border-separator text-caption text-foreground m-0 overflow-x-auto rounded-[var(--radius)] border p-3 font-mono"
            >
              {evidence.journalTail.join("\n")}
            </pre>
          )}
        </div>
      )}

      <div
        data-slot="unknown-action-bar"
        className="border-separator flex flex-wrap items-center justify-between gap-3 border-t pt-3"
      >
        <span className="text-caption text-muted">躬行不会自动重试，也不会自动判断结果。</span>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="tertiary"
            size="sm"
            data-testid="unknown-view-records"
            {...(stale ? { "aria-disabled": true } : {})}
            aria-label={stale ? "查看记录（核心未连接）" : "查看记录"}
            onPress={() => {
              // Opening the records asks the core (task.openLane); not while it is unreachable.
              if (stale) return;
              setShowRecords((prev) => !prev);
              onViewRecords?.();
            }}
          >
            <Icon name="file-clock" size={14} aria-hidden="true" />
            查看记录
          </Button>
          <Button
            type="button"
            variant="tertiary"
            size="sm"
            data-testid="unknown-mark-result"
            {...(stale ? { "aria-disabled": true } : {})}
            aria-label={stale ? "标记结果（核心未连接）" : "标记结果"}
            onPress={() => {
              if (!stale) {
                setResolveError(null);
                setPanel("mark");
              }
            }}
          >
            标记结果
          </Button>
          <Button
            type="button"
            variant="tertiary"
            size="sm"
            data-testid="unknown-redispatch"
            {...(stale ? { "aria-disabled": true } : {})}
            aria-label={stale ? "重新派发（核心未连接）" : "重新派发"}
            onPress={() => {
              if (!stale) setPanel("redispatch");
            }}
          >
            重新派发
          </Button>
        </div>
      </div>

      {panel === "mark" && (
        <ModalDialog
          labelledBy={markTitleId}
          slot="mark-result-dialog"
          className="bg-background border-separator flex w-full flex-col gap-3 rounded-[var(--field-radius)] border p-4 text-left"
          cancelDisabled={busy}
          onCancel={() => setPanel("none")}
        >
          <h3 id={markTitleId} className="text-ui text-foreground m-0 font-semibold">
            为 {subjectLabel} 标记结果
          </h3>
          <div className="flex flex-col gap-1">
            <label htmlFor={markNoteId} className="text-caption text-muted">
              核对说明（可选）
            </label>
            <input
              id={markNoteId}
              type="text"
              value={markNote}
              disabled={busy}
              onChange={(event) => setMarkNote(event.currentTarget.value)}
              placeholder="例如：已在目标仓库核对执行记录"
              className="bg-surface border-separator text-ui text-foreground rounded-[var(--radius)] border px-3 py-1.5"
            />
          </div>
          {resolveError !== null && <ResolveError text={resolveError} />}
          <div ref={cancelWrapRef} className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="tertiary"
              size="sm"
              data-default-action="true"
              isDisabled={busy}
              onPress={() => setPanel("none")}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="mark-done-btn"
              isPending={busy}
              onPress={() => {
                void runResolve("done");
              }}
            >
              {doneWord}
            </Button>
            <Button
              type="button"
              variant="danger-soft"
              size="sm"
              data-testid="mark-failed-btn"
              isPending={busy}
              onPress={() => {
                void runResolve("failed");
              }}
            >
              {failedWord}
            </Button>
          </div>
        </ModalDialog>
      )}

      {panel === "redispatch" && (
        <ModalDialog
          role="alertdialog"
          labelledBy={redispatchTitleId}
          describedBy={redispatchDescId}
          slot="redispatch-dialog"
          className="bg-background border-separator flex flex-col gap-3 rounded-[var(--field-radius)] border p-4"
          cancelDisabled={busy}
          onCancel={() => setPanel("none")}
        >
          <h3 id={redispatchTitleId} className="text-ui text-foreground m-0 font-semibold">
            重新派发 {subjectLabel}？
          </h3>
          <p id={redispatchDescId} className="text-caption text-muted m-0">
            上一次操作可能已经发生。重新派发会新建一次尝试，旧尝试记录与工作区仍会保留便于对照。
          </p>
          {resolveError !== null && <ResolveError text={resolveError} />}
          <div ref={cancelWrapRef} className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="tertiary"
              size="sm"
              data-default-action="true"
              isDisabled={busy}
              onPress={() => setPanel("none")}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              data-testid="confirm-redispatch-btn"
              isPending={busy}
              onPress={() => {
                void runResolve("redispatch");
              }}
            >
              重新派发
            </Button>
          </div>
        </ModalDialog>
      )}
    </section>
  );
}
