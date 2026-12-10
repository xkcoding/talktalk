// Attention dedupe keys, notification keys and pull-request observation keys (spec "Scalars,
// times and keys"; design.md D18). Pure string builders: callers supply digests.
import type { AttemptId, CredentialId, RequestKey, TaskId } from "./ids.ts";
import type { Timestamp } from "./time.ts";

export const CI_STATES = ["none", "pending", "green", "red"] as const;
export type CiState = (typeof CI_STATES)[number];
export const PR_STATES = ["open", "merged", "closed"] as const;
export type PrState = (typeof PR_STATES)[number];

/**
 * The question text whose SHA-256 hex goes into the question dedupe key: Unicode NFC, trimmed,
 * every whitespace run collapsed to one space.
 */
export function normalizeQuestion(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/g, " ");
}

export const dedupeKey = {
  approval: (requestKey: RequestKey) => `approval:${requestKey}`,
  /** `questionSha256` is the lowercase hex SHA-256 of `normalizeQuestion(text)`. */
  question: (attemptId: AttemptId, questionSha256: string) => {
    if (!/^[0-9a-f]{64}$/.test(questionSha256)) throw new TypeError("question digest must be 64 lowercase hex");
    return `question:${attemptId}:${questionSha256}`;
  },
  review: (taskId: TaskId, candidateSha: string) => `review:${taskId}:${candidateSha}`,
  merge: (taskId: TaskId, prNumber: number) => `merge:${taskId}:${prNumber}`,
  unknown: (taskId: TaskId, generation: number, reason: string) => `unknown:${taskId}:${generation}:${reason}`,
  credential: (credentialId: CredentialId) => `credential:${credentialId}`,
} as const;

/** One notification per (entity, id, state, since) (INV-NOTIFY-001, owned by `attention`). */
export function notificationKey(entity: string, id: string, state: string, since: Timestamp): string {
  return `notify:${entity}:${id}:${state}:${since}`;
}

/** A CI change on an unchanged PR state is a new observation, so `ciState` is part of the key. */
export function prObservationKey(
  taskId: TaskId,
  prNumber: number,
  state: PrState,
  ciState: CiState,
  mergeSha: string | null,
): string {
  return `pr:${taskId}:${prNumber}:${state}:${ciState}:${mergeSha ?? "-"}`;
}
