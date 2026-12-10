// The `tt` channel (design.md D15, spec "tt channel"): one `tt.call` per connection to the lane's
// `tt.sock`, one `tt.reply`. Only allowlisted ops; every other name, including every owner command,
// is `not_permitted` (INV-SEC-001).
import { ErrorSchema, errorFrom, type ProtocolError } from "../errors.ts";
import { answerValue, generation, label, protocolVersion } from "../fields.ts";
import { isPlainObject, s, type Infer } from "../schema.ts";

/** Environment the lane host gives `tt` (TT_ATTEMPT_ID added to overview §2.5's list, §2.6.3). */
export const TT_ENV = ["TT_SOCKET", "TT_TASK_ID", "TT_ATTEMPT_ID", "TT_GENERATION"] as const;

const relativePath = s.refine(s.string({ min: 1, max: 1024 }), (path) => {
  if (path.startsWith("/")) return { reason: "must be relative to the worktree", slug: "path_outside_worktree" };
  if (path.split("/").includes("..")) return { reason: "must not contain ..", slug: "path_outside_worktree" };
  if (path.includes("\0")) return "must not contain NUL";
  return new TextEncoder().encode(path).length > 1024 ? "must be at most 1024 bytes" : undefined;
});

export const TT_OPS = {
  report: {
    args: s.object({ kind: s.enum(["progress", "blocked", "ready"]), summary: s.string({ min: 1, max: 2000 }) }),
    /** `applied: false` = accepted durably, applied later. */
    value: s.object({ applied: s.boolean() }),
  },
  ask: {
    args: s.object({
      question: s.string({ min: 1, max: 4000 }),
      options: s.optional(s.array(s.object({ id: s.string({ min: 1, max: 64 }), label }), { max: 8 })),
      timeoutMs: s.optional(s.int({ min: 1, max: 86_400_000 })),
    }),
    value: s.object({ answer: answerValue }),
  },
  "artifact.add": {
    args: s.object({ path: relativePath, kind: s.optional(s.enum(["log", "screenshot", "report", "other"])) }),
    value: s.object({ artifactId: s.id("artifact") }),
  },
} as const;
export type TtOp = keyof typeof TT_OPS;
/** Reserved for later slices; `not_permitted` in Slice 1. */
export const RESERVED_TT_OPS = ["review.submit", "memory.add"] as const;

export function ttOpAllowed(op: string): op is TtOp {
  return Object.hasOwn(TT_OPS, op);
}

const anObject = (value: unknown) => (isPlainObject(value) ? undefined : "expected an object");

export const TtCall = s.object({
  type: s.literal("tt.call"),
  protocolVersion,
  callId: s.id("call"),
  taskId: s.id("task"),
  attemptId: s.id("attempt"),
  generation,
  op: s.string({ min: 1, max: 64 }),
  args: s.refine(s.unknown(), anObject),
});
export const TtReply = s.refine(
  s.object({
    type: s.literal("tt.reply"),
    callId: s.id("call"),
    ok: s.boolean(),
    value: s.optional(s.unknown()),
    error: s.optional(ErrorSchema),
  }),
  (reply) => ((reply.error === undefined) === reply.ok ? undefined : "ok iff no error"),
);
export const TtFrame = s.union("type", [TtCall, TtReply]);
export type TtFrame = Infer<typeof TtFrame>;

export type DecodedTtCall = { [O in TtOp]: { readonly op: O; readonly args: Infer<(typeof TT_OPS)[O]["args"]> } }[TtOp];

/** The pair was built from `TT_OPS[op]`, so its args match the op by construction. */
const isDecodedTtCall = (call: { op: TtOp; args: unknown }): call is DecodedTtCall => isPlainObject(call.args);

/** Decode a call's op and args: `not_permitted` for any op outside the allowlist, else `invalid_args`. */
export function decodeTtCall(
  op: string,
  args: unknown,
): { readonly ok: true; readonly call: DecodedTtCall } | { readonly ok: false; readonly error: ProtocolError } {
  if (!ttOpAllowed(op))
    return { ok: false, error: errorFrom("not_permitted", `op ${JSON.stringify(op)} is not permitted`) };
  const result = TT_OPS[op].args.decode(args);
  if (!result.ok) {
    const field = result.path === "" ? "args" : result.path;
    const details =
      result.slug === "path_outside_worktree" ? { field, reason: "path_outside_worktree" as const } : { field };
    return { ok: false, error: errorFrom("invalid_args", `${op}: ${field} ${result.reason}`, { details }) };
  }
  const call = { op, args: result.value };
  return isDecodedTtCall(call) ? { ok: true, call } : { ok: false, error: errorFrom("internal", "unreachable") };
}
