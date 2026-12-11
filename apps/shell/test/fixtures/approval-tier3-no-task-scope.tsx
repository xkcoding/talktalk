import type { AttentionId } from "@talktalk/protocol";

import { buildApprovalAnswerCommand, type ApprovalAnswerCommand } from "../../src/approval/index.ts";

const attentionId: AttentionId = "attention_01ARZ3NDEKTSV4RRFFQ69G0001";

export const badTier3Command: ApprovalAnswerCommand<3> = {
  kind: "answer",
  attentionId,
  tier: 3,
  decision: "allow_for_task",
};

export const badTier3Built = buildApprovalAnswerCommand(attentionId, 3, "allow_for_task");
