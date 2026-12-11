import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";
import type { ApprovalCommand } from "./types.ts";

/**
 * Send one owner decision on an approval card as its protocol command: an answer goes out as
 * `attention.answer` on the card's attention item, a resend as `approval.resend`. The control key
 * makes a second press while the first is in flight return the same command (no second id).
 */
export function submitApprovalCommand(
  client: Pick<CommandClient, "issue">,
  command: ApprovalCommand,
): Promise<CommandOutcome> {
  if (command.kind === "resend") {
    return client.issue(
      "approval.resend",
      { approvalId: command.approvalId },
      { controlKey: `approval.resend:${command.approvalId}` },
    );
  }
  const answer =
    command.note !== undefined && command.note.length > 0
      ? { decision: command.decision, note: command.note }
      : { decision: command.decision };
  return client.issue(
    "attention.answer",
    { attentionId: command.attentionId, answer },
    { controlKey: `approval.answer:${command.attentionId}` },
  );
}
