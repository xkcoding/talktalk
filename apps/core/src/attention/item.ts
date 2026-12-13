import {
  type AttentionId,
  type AttemptId,
  type CredentialId,
  type EntityId,
  type RequestKey,
  type TaskId,
  type Tier,
  type Timestamp,
} from "@talktalk/protocol";

/** The queue lifecycle is separate from the origin's display lifecycle. */
type ItemState = "open" | "answered" | "superseded";
type ItemKind = "approval" | "question" | "review" | "merge" | "unknown_outcome" | "blocked" | "credential" | "source";
type ItemOrigin =
  | {
      readonly taskId: TaskId;
      readonly attemptId: AttemptId;
      readonly generation: number;
      readonly requestKey?: RequestKey;
    }
  | { readonly jobId: string; readonly runId: string }
  | { readonly credentialId: CredentialId }
  | { readonly entity: EntityId; readonly id: string };
interface ItemOption {
  readonly id: string;
  readonly label: string;
}
interface ItemContext {
  readonly agent: string;
  readonly lane: string;
  readonly changeId: string;
  /** Redacted question or normalized action, supplied by the persistence boundary. */
  readonly text: string;
}
export interface Item {
  readonly id: AttentionId;
  readonly kind: ItemKind;
  readonly origin: ItemOrigin;
  readonly subject: { readonly entity: EntityId; readonly id: string };
  readonly displayState: string;
  readonly state: ItemState;
  readonly dedupeKey: string;
  readonly options: readonly ItemOption[];
  readonly answerable: boolean;
  readonly freeText: boolean;
  readonly context: ItemContext;
  readonly since: Timestamp;
  readonly previousItemId?: AttentionId;
  readonly reason?: string;
  readonly decider: string;
}

/** Agent timeout hints deliberately have no place in this domain model. */
type NewItem = Pick<Item, "id" | "origin" | "subject" | "dedupeKey" | "context" | "since"> &
  (
    | { readonly kind: "approval"; readonly tier: Tier }
    | { readonly kind: "question"; readonly choices: readonly ItemOption[] }
    | { readonly kind: Exclude<ItemKind, "approval" | "question">; readonly displayState: string }
  );

const APPROVAL_OPTIONS = {
  allow_once: { id: "allow_once", label: "仅允许一次" },
  allow_for_task: { id: "allow_for_task", label: "此任务内允许" },
  deny: { id: "deny", label: "拒绝" },
} as const;

/** Options are a snapshot of the normalized question entity, never arbitrary answer-time input. */
export function createItem(input: NewItem): Item {
  if ((input.kind === "question" || input.kind === "approval") && !("attemptId" in input.origin))
    throw new TypeError("answerable item requires task origin");
  if (input.kind === "approval" && !("requestKey" in input.origin && input.origin.requestKey !== undefined))
    throw new TypeError("approval requires request identity");
  if (input.kind === "question" && input.subject.entity !== "question")
    throw new TypeError("question requires question display entity");
  if (
    input.kind === "question" &&
    (input.choices.length > 8 ||
      new Set(input.choices.map((choice) => choice.id)).size !== input.choices.length ||
      input.choices.some((choice) => choice.id.length === 0))
  )
    throw new TypeError("invalid question choices");
  const answerable = input.kind === "approval" || input.kind === "question";
  const options =
    input.kind === "approval"
      ? input.tier === 3
        ? [APPROVAL_OPTIONS.allow_once, APPROVAL_OPTIONS.deny]
        : [APPROVAL_OPTIONS.allow_once, APPROVAL_OPTIONS.allow_for_task, APPROVAL_OPTIONS.deny]
      : input.kind === "question"
        ? input.choices
        : [];
  return {
    id: input.id,
    kind: input.kind,
    origin: { ...input.origin },
    subject: { ...input.subject },
    context: { ...input.context },
    dedupeKey: input.dedupeKey,
    since: input.since,
    state: "open",
    displayState: answerable ? "pending" : input.displayState,
    options: options.map((option) => ({ id: option.id, label: option.label })),
    answerable,
    freeText: input.kind === "question",
    decider: "rule:attention.origin",
  };
}

export type ItemEvent =
  | { readonly type: "answer"; readonly at: Timestamp }
  | {
      readonly type: "origin_closed";
      readonly at: Timestamp;
      readonly state: string;
      readonly resolvedByOwner: boolean;
      readonly reason?: string;
    }
  | { readonly type: "delivery_failed"; readonly at: Timestamp; readonly reason: "agent_disconnected" };

/** Invalid events are identity operations: no timeout or terminal-state event resurrects an item. */
export function reduceItem(item: Item, event: ItemEvent): Item {
  const { reason: _previousReason, ...withoutReason } = item;
  switch (event.type) {
    case "answer":
      if (item.state !== "open" || !item.answerable) return item;
      return { ...withoutReason, state: "answered", displayState: "sending", since: event.at, decider: "owner" };
    case "delivery_failed":
      if (!item.answerable || item.state !== "answered" || item.displayState !== "sending") return item;
      return {
        ...item,
        state: "open",
        displayState: "delivery_failed",
        reason: event.reason,
        since: event.at,
        decider: "rule:attention.delivery_failed",
      };
    case "origin_closed":
      if (item.state === "superseded") return item;
      return {
        ...withoutReason,
        state: event.resolvedByOwner ? "answered" : "superseded",
        displayState: event.state,
        ...(event.reason === undefined ? {} : { reason: event.reason }),
        since: event.at,
        decider: event.resolvedByOwner ? "owner" : "rule:attention.origin_closed",
      };
  }
  return item;
}
