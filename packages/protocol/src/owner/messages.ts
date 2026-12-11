// Owner channel frames (design.md D6; spec "Owner channel handshake", "Subscriptions and
// snapshots", "Change stream", "Commands, results and receipts").
import { ErrorSchema } from "../errors.ts";
import { protocolVersion, seq, version } from "../fields.ts";
import { isPlainObject, s, type Infer } from "../schema.ts";
import { ENTITY_IDS } from "../states.ts";
import { COMMANDS, isCommandName } from "./commands.ts";
import { Row } from "./rows.ts";

export const CLIENT_KINDS = ["shell", "notifier", "devtool", "e2e"] as const;
export const CLIENT_MODES = ["full", "notify-only"] as const;

const subscriptionId = s.id("sub");
const commandId = s.id("cmd");
const nonce = s.int();
const anObject = (value: unknown) => (isPlainObject(value) ? undefined : "expected an object");

export const Hello = s.object({
  type: s.literal("hello"),
  client: s.object({ kind: s.enum(CLIENT_KINDS), version: s.string({ min: 1, max: 64 }) }),
  mode: s.enum(CLIENT_MODES),
  protocolVersion,
  /**
   * `null` from the WebView; the shell's Rust host sets the owner token before forwarding.
   * Secret-typed: frame logging redacts it (AGENTS.md N2).
   */
  token: s.nullable(s.refine(s.secret({ max: 256 }), (token) => (token.length > 0 ? undefined : "must not be empty"))),
});
export const Subscribe = s.object({
  type: s.literal("subscribe"),
  subscriptionId,
  /** Checked against the Slice 1 topics by the core (`invalidTopics`): unknown is non-fatal. */
  topics: s.array(s.string({ min: 1, max: 64 }), { min: 1, max: 16 }),
});
export const Unsubscribe = s.object({ type: s.literal("unsubscribe"), subscriptionId });
export const Command = s.object({
  type: s.literal("command"),
  commandId,
  name: s.string({ min: 1, max: 64 }),
  /**
   * Decoded by `decodeCommand(name, args)`: an unknown name or bad args is a result, not fatal.
   * Redaction (logFrame) uses the named command's argument schema.
   */
  args: s.dynamic(s.refine(s.unknown(), anObject), (frame) => {
    const name = frame["name"];
    return typeof name === "string" && isCommandName(name) ? COMMANDS[name].args.node : undefined;
  }),
});
export const Ping = s.object({ type: s.literal("ping"), nonce });
export const Presence = s.object({
  type: s.literal("presence"),
  focused: s.boolean(),
  visible: s.array(s.object({ entity: s.enum(ENTITY_IDS), id: s.string({ min: 1, max: 64 }) }), { max: 64 }),
});

export const ClientFrame = s.union("type", [Hello, Subscribe, Unsubscribe, Command, Ping, Presence]);
export type ClientFrame = Infer<typeof ClientFrame>;

export const Receipt = s.object({ commandId, seq, at: s.timestamp(), duplicate: s.boolean() });

export const Welcome = s.object({
  type: s.literal("welcome"),
  coreVersion: s.string({ min: 1, max: 64 }),
  protocolVersion,
  bootId: s.id("boot"),
  serverTime: s.timestamp(),
});
export const Snapshot = s.object({
  type: s.literal("snapshot"),
  subscriptionId,
  asOf: s.timestamp(),
  seq,
  chunk: s.object({ index: s.int({ min: 0 }), last: s.boolean() }),
  rows: s.array(Row, { max: 100_000 }),
});
/** `delete` iff `row` is null (protocol 1.1). */
export const CHANGE_OPS = ["insert", "update", "delete"] as const;

function changedProblem(frame: {
  readonly entity: string;
  readonly id: string;
  readonly row: { readonly entity: string; readonly id: string; readonly version: number } | null;
  readonly op?: (typeof CHANGE_OPS)[number] | undefined;
  readonly rowVersion?: number | undefined;
}): string | undefined {
  if (frame.row !== null && (frame.row.entity !== frame.entity || frame.row.id !== frame.id))
    return "row entity and id must match the frame";
  if (frame.op !== undefined && (frame.op === "delete") !== (frame.row === null))
    return "op must be delete exactly when row is null";
  if (frame.rowVersion !== undefined && frame.row !== null && frame.rowVersion !== frame.row.version)
    return "rowVersion must equal row.version";
  return undefined;
}

/**
 * Several frames may share a `seq` (one transaction); the change identity
 * `(seq, entity, id, rowVersion, op)` tells them apart (spec "Change identity", INV-PROTOCOL-008).
 */
export const Changed = s.refine(
  s.object({
    type: s.literal("changed"),
    subscriptionId,
    seq,
    entity: s.string({ min: 1, max: 32 }),
    id: s.string({ min: 1, max: 64 }),
    /** `null`: the row left the topic. */
    row: s.nullable(Row),
    /** Since 1.1. */
    op: s.optional(s.enum(CHANGE_OPS)),
    /** Since 1.1: `row.version`, or the removed row's last version for a delete. */
    rowVersion: s.optional(version),
  }),
  changedProblem,
);
export const Result = s.refine(
  s.object({
    type: s.literal("result"),
    commandId,
    ok: s.boolean(),
    receipt: s.optional(Receipt),
    value: s.optional(s.unknown()),
    error: s.optional(ErrorSchema),
  }),
  (frame) => {
    if (frame.ok) return frame.receipt !== undefined && frame.error === undefined ? undefined : "ok needs receipt";
    return frame.error !== undefined && frame.receipt === undefined ? undefined : "not ok needs error";
  },
);
export const ErrorFrame = s.object({
  type: s.literal("error"),
  error: ErrorSchema,
  fatal: s.boolean(),
  ref: s.optional(s.object({ subscriptionId: s.optional(subscriptionId), commandId: s.optional(commandId) })),
});
export const Pong = s.object({ type: s.literal("pong"), nonce });

export const CoreFrame = s.union("type", [Welcome, Snapshot, Changed, Result, ErrorFrame, Pong]);
export type CoreFrame = Infer<typeof CoreFrame>;

/**
 * Frames a `notify-only` connection may send after `hello` (closed-shell fallback path (b)):
 * `subscribe` to `attention` only, `unsubscribe`, `ping`. Every `command` returns `not_permitted`.
 */
export function notifyOnlyAllows(frame: ClientFrame): boolean {
  switch (frame.type) {
    case "subscribe":
      return frame.topics.every((topic) => topic === "attention");
    case "unsubscribe":
    case "ping":
      return true;
    default:
      return false;
  }
}

/** `presence` is accepted only from `shell` clients in `full` mode; others get non-fatal `not_permitted`. */
export function presenceAllowed(client: { readonly kind: string; readonly mode: string }): boolean {
  return client.kind === "shell" && client.mode === "full";
}
