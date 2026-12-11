import { labelOf } from "../status/registry.ts";

/**
 * Single keyboard shortcut table for the approval card and queue
 * (design/screens/approval-card/spec.md § Keyboard).
 */
export type ApprovalShortcutAction =
  | "allow_once_or_retry"
  | "allow_for_task"
  | "deny"
  | "toggle_details"
  | "escape"
  | "queue_prev"
  | "queue_next";

export interface ApprovalShortcutSpec {
  readonly action: ApprovalShortcutAction;
  readonly keys: string;
  readonly description: string;
}

export const APPROVAL_SHORTCUTS: readonly ApprovalShortcutSpec[] = [
  { action: "allow_once_or_retry", keys: "⌘↩", description: `允许一次；${labelOf("approval.delivery_failed")}时重试` },
  { action: "allow_for_task", keys: "⌥⌘↩", description: "本任务内允许（第 3 级忽略）" },
  { action: "deny", keys: "⌘⌫", description: "拒绝（输入备注时忽略）" },
  { action: "toggle_details", keys: "Space", description: "展开或收起详情" },
  { action: "escape", keys: "Esc", description: "离开备注框，再按收起详情" },
  { action: "queue_prev", keys: "↑", description: "切换到上一项审批" },
  { action: "queue_next", keys: "↓", description: "切换到下一项审批" },
] as const;

export interface ShortcutKeyInput {
  readonly key: string;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}

export interface ShortcutContext {
  readonly typing: boolean;
  readonly onInteractiveControl: boolean;
  readonly canAllowForTask: boolean;
}

/**
 * Pure matcher over the single keyboard table. Returns null when the key does not trigger an
 * approval action (e.g. ⌥⌘↩ on tier 3, ⌘⌫ while typing, Space on a button).
 */
export function matchApprovalShortcut(
  event: ShortcutKeyInput,
  context: ShortcutContext,
): ApprovalShortcutAction | null {
  if (event.key === "Escape") {
    return "escape";
  }

  if (event.metaKey && !event.ctrlKey && event.key === "Enter") {
    if (event.altKey) {
      return context.canAllowForTask ? "allow_for_task" : null;
    }
    return "allow_once_or_retry";
  }

  if (event.metaKey && !event.ctrlKey && !event.altKey && event.key === "Backspace") {
    return context.typing ? null : "deny";
  }

  if (context.typing) return null;

  if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    if (event.key === " " && !context.onInteractiveControl) {
      return "toggle_details";
    }
    if (event.key === "ArrowUp") return "queue_prev";
    if (event.key === "ArrowDown") return "queue_next";
  }

  return null;
}
