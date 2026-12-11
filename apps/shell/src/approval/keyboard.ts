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
 * The approval keyboard set, in one place: this matcher. Returns null when the key does not trigger an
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
