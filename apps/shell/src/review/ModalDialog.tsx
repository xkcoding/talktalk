import { useEffect, useRef, type ReactNode, type RefObject } from "react";

import "./review.css";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keep Tab inside the dialog: WebKit's native modal lets focus leave for the browser chrome. */
function wrapTab(dialog: HTMLDialogElement, event: KeyboardEvent): void {
  if (event.key !== "Tab") return;
  const focusables = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
  const first = focusables[0];
  const last = focusables.at(-1);
  if (first === undefined || last === undefined) {
    event.preventDefault();
    return;
  }
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !dialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

export interface ModalDialogProps {
  readonly role?: "dialog" | "alertdialog";
  readonly labelledBy: string;
  readonly describedBy?: string;
  readonly slot: string;
  readonly className: string;
  /** Esc and the platform's cancel gesture; the dialog closes when the caller stops rendering it. */
  readonly onCancel: () => void;
  /** While the dialog's command is in flight Esc does nothing, like its disabled Cancel button. */
  readonly cancelDisabled?: boolean;
  readonly dialogRef?: RefObject<HTMLDialogElement | null>;
  readonly children: ReactNode;
}

/**
 * A confirmation as a real modal (finding 11): `showModal()` puts it in the top layer, makes the
 * rest of the page inert and keeps Tab inside it. The caller mounts it to open and unmounts it to
 * close; the caller's own focus rule (Cancel first) still applies.
 */
export function ModalDialog({
  role = "dialog",
  labelledBy,
  describedBy,
  slot,
  className,
  onCancel,
  cancelDisabled = false,
  dialogRef,
  children,
}: ModalDialogProps) {
  const ownRef = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dialog = ownRef.current;
    if (dialog === null) return undefined;
    // Focus goes back to whatever opened the dialog when it closes (the dialog unmounts first, so
    // the platform's own restore cannot run).
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (opener?.isConnected === true) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={(node) => {
        ownRef.current = node;
        if (dialogRef !== undefined) dialogRef.current = node;
      }}
      role={role === "alertdialog" ? "alertdialog" : undefined}
      aria-modal="true"
      aria-labelledby={labelledBy}
      {...(describedBy !== undefined ? { "aria-describedby": describedBy } : {})}
      data-slot={slot}
      className={`modal-dialog text-foreground ${className}`}
      onCancel={(event) => {
        event.preventDefault();
        if (!cancelDisabled) onCancel();
      }}
      onKeyDown={(event) => {
        if (ownRef.current !== null) wrapTab(ownRef.current, event.nativeEvent);
      }}
    >
      {children}
    </dialog>
  );
}
