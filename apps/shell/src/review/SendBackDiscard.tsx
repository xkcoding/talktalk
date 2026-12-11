import { Button } from "@heroui/react";
import type { CommandArgs, TaskId } from "@talktalk/protocol";
import { useEffect, useId, useRef, useState } from "react";

import { outcomeError, type SettingsOutcome } from "../settings/outcome.ts";

import "./review.css";
import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";
import { ModalDialog } from "./ModalDialog.tsx";

export async function submitTaskSendBack(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"task.sendBack">,
): Promise<CommandOutcome> {
  return await client.issue("task.sendBack", args);
}

export async function submitTaskDiscard(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"task.discard">,
): Promise<CommandOutcome> {
  return await client.issue("task.discard", args);
}

export interface SendBackPanelProps {
  readonly taskId: TaskId;
  readonly agentName: string;
  readonly initialNote?: string;
  readonly stale?: boolean;
  readonly busy?: boolean;
  readonly onSendBack: (args: CommandArgs<"task.sendBack">) => Promise<void> | void;
  readonly onCancel?: () => void;
}

export function SendBackPanel({
  taskId,
  agentName,
  initialNote = "",
  stale = false,
  busy = false,
  onSendBack,
  onCancel,
}: SendBackPanelProps) {
  const [note, setNote] = useState(initialNote);
  const [submitting, setSubmitting] = useState(false);
  const inFlightRef = useRef(false);
  const inputId = useId();
  const hintId = useId();

  const trimmed = note.trim();
  const isBusy = busy || submitting;
  const inactiveReason = stale ? "核心未连接，暂时不能退回" : trimmed.length === 0 ? "请先填写修改说明" : null;

  const handleSubmit = async () => {
    if (inactiveReason !== null || isBusy || inFlightRef.current) return;
    inFlightRef.current = true;
    setSubmitting(true);
    try {
      await onSendBack({ taskId, note: trimmed });
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-label="退回修改"
      data-slot="send-back-panel"
      className="bg-surface border-separator flex flex-col gap-3 rounded-[var(--field-radius)] border p-4"
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={inputId} className="text-ui text-foreground font-medium">
          给 {agentName} 的修改说明
        </label>
        <textarea
          id={inputId}
          aria-describedby={hintId}
          value={note}
          disabled={stale || isBusy}
          rows={3}
          onChange={(event) => setNote(event.currentTarget.value)}
          placeholder="说明需要补充或修改的内容"
          className="bg-background border-separator text-ui text-foreground rounded-[var(--radius)] border px-3 py-2 font-sans"
        />
        <p id={hintId} className="text-caption text-muted m-0">
          退回后任务重新执行，不占用自动修复轮次；完成后会再次验证并交给你验收。
        </p>
      </div>

      <div className="flex items-center justify-end gap-2">
        {onCancel !== undefined && (
          <Button type="button" variant="ghost" size="sm" isDisabled={isBusy} onPress={() => onCancel()}>
            取消
          </Button>
        )}
        <Button
          type="button"
          variant="primary"
          size="sm"
          isPending={isBusy}
          data-busy={isBusy ? "true" : undefined}
          data-inactive={inactiveReason !== null ? "true" : undefined}
          {...(inactiveReason !== null ? { "aria-disabled": true } : {})}
          aria-label={inactiveReason !== null ? `退回（${inactiveReason}）` : "退回"}
          data-testid="send-back-submit"
          onPress={() => {
            void handleSubmit();
          }}
        >
          退回
        </Button>
      </div>
    </section>
  );
}

export interface DiscardDialogProps {
  readonly open: boolean;
  readonly taskId: TaskId;
  readonly changeId: string;
  readonly branch?: string;
  /** Facts the core reports; each clause is left out when unknown. */
  readonly unmergedCommitCount?: number;
  readonly filesChanged?: number;
  readonly addedLines?: number;
  readonly removedLines?: number;
  readonly stale?: boolean;
  /** Reports the core's refusal; the dialog then stays open and shows it. */
  readonly onConfirmDiscard: (args: CommandArgs<"task.discard">) => Promise<SettingsOutcome> | SettingsOutcome;
  readonly onCancel: () => void;
}

export function DiscardDialog({
  open,
  taskId,
  changeId,
  branch,
  unmergedCommitCount,
  filesChanged,
  addedLines,
  removedLines,
  stale = false,
  onConfirmDiscard,
  onCancel,
}: DiscardDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const cancelWrapRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const cancelBtn = cancelWrapRef.current?.querySelector<HTMLButtonElement>("button");
    cancelBtn?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !inFlightRef.current) {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  const handleConfirm = async () => {
    if (stale || submitting || inFlightRef.current) return;
    inFlightRef.current = true;
    setSubmitting(true);
    try {
      setDiscardError(outcomeError(await onConfirmDiscard({ taskId })));
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const diffClause =
    filesChanged !== undefined && addedLines !== undefined && removedLines !== undefined
      ? `（${filesChanged} 个文件，+${addedLines} −${removedLines}）`
      : "";

  return (
    <ModalDialog
      role="alertdialog"
      labelledBy={titleId}
      describedBy={descId}
      slot="discard-dialog"
      className="bg-surface border-separator flex max-w-md flex-col gap-3 rounded-[var(--field-radius)] border p-5 shadow-lg"
      cancelDisabled={submitting}
      onCancel={onCancel}
    >
      <h2 id={titleId} className="text-title text-foreground m-0">
        放弃 {changeId}？
      </h2>
      <p id={descId} className="text-ui text-muted m-0">
        未合并的改动
        {unmergedCommitCount !== undefined ? `（${unmergedCommitCount} 个未合并提交${diffClause}）` : diffClause}
        会随工作区一起删除
        {branch !== undefined && (
          <>
            ，分支 <code className="font-mono text-foreground">{branch}</code> 也会删除
          </>
        )}
        。这一步不能撤销。
      </p>
      {discardError !== null && (
        <p role="alert" data-testid="discard-error" className="text-ui text-foreground m-0">
          没有放弃：{discardError}
        </p>
      )}

      <div ref={cancelWrapRef} className="flex items-center justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="tertiary"
          size="sm"
          data-default-action="true"
          isDisabled={submitting}
          onPress={() => onCancel()}
        >
          取消
        </Button>
        <Button
          type="button"
          variant="danger"
          size="sm"
          isPending={submitting}
          data-busy={submitting ? "true" : undefined}
          data-testid="discard-confirm"
          {...(stale ? { "aria-disabled": true } : {})}
          aria-label={stale ? "放弃任务（核心未连接）" : "放弃任务"}
          onPress={() => {
            void handleConfirm();
          }}
        >
          放弃任务
        </Button>
      </div>
    </ModalDialog>
  );
}
