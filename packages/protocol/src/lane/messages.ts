// The lane-host channel (design.md D15, spec "Lane-host channel"): lane host <-> core over
// `<control dir>/run/lanes.sock`. The per-lane token is passed at spawn and never put in argv.
import { ErrorSchema } from "../errors.ts";
import { generation, protocolVersion } from "../fields.ts";
import { isPlainObject, s, type Infer } from "../schema.ts";

const laneLine = s.string({ max: 16 * 1024 * 1024 });
const connEpoch = s.int({ min: 1 });
const claimEpoch = s.int({ min: 1 });
const outboxId = s.id("effect");
const nonce = s.int();

export const LaneHello = s.object({
  type: s.literal("lane.hello"),
  laneId: s.id("lane"),
  laneToken: s.secret({ max: 256 }),
  protocolVersion,
  hostPid: s.int({ min: 1 }),
  agentPid: s.nullable(s.int({ min: 1 })),
  connEpoch,
  /** Offset of the last journal line; -1 when the journal is empty. */
  journalHead: s.int({ min: -1 }),
});
export const LaneJournal = s.object({
  type: s.literal("lane.journal"),
  offset: s.int({ min: 0 }),
  connEpoch,
  at: s.timestamp(),
  /** The agent's JSON-RPC line, redacted by the lane host. */
  line: laneLine,
});
export const LaneTt = s.object({
  type: s.literal("lane.tt"),
  callId: s.id("call"),
  taskId: s.id("task"),
  attemptId: s.id("attempt"),
  generation,
  op: s.string({ min: 1, max: 64 }),
  args: s.refine(s.unknown(), (value) => (isPlainObject(value) ? undefined : "expected an object")),
});
export const LaneWriteResult = s.object({
  type: s.literal("lane.writeResult"),
  outboxId,
  claimEpoch,
  written: s.boolean(),
  error: s.optional(ErrorSchema),
});
export const LaneExited = s.object({
  type: s.literal("lane.exited"),
  connEpoch,
  code: s.nullable(s.int()),
  signal: s.nullable(s.string({ min: 1, max: 32 })),
  at: s.timestamp(),
});
export const LanePong = s.object({ type: s.literal("pong"), nonce });

export const LaneHostFrame = s.union("type", [LaneHello, LaneJournal, LaneTt, LaneWriteResult, LaneExited, LanePong]);
export type LaneHostFrame = Infer<typeof LaneHostFrame>;

export const LaneWelcome = s.object({
  type: s.literal("lane.welcome"),
  coreVersion: s.string({ min: 1, max: 64 }),
  protocolVersion,
  /** Highest journal offset the core has applied; -1 = none. */
  ackedOffset: s.int({ min: -1 }),
});
export const LaneAck = s.object({ type: s.literal("lane.ack"), offset: s.int({ min: 0 }) });
export const LaneWrite = s.object({ type: s.literal("lane.write"), outboxId, claimEpoch, line: laneLine });
export const LaneTtReply = s.refine(
  s.object({
    type: s.literal("lane.ttReply"),
    callId: s.id("call"),
    ok: s.boolean(),
    value: s.optional(s.unknown()),
    error: s.optional(ErrorSchema),
  }),
  (reply) => ((reply.error === undefined) === reply.ok ? undefined : "ok iff no error"),
);
/** The attempt is terminal: close its `tt.sock` (INV-DISPATCH-009). */
export const LaneCloseTt = s.object({ type: s.literal("lane.closeTt") });
export const LaneStop = s.object({ type: s.literal("lane.stop"), reason: s.enum(["task_ended", "owner", "shutdown"]) });
export const LanePing = s.object({ type: s.literal("ping"), nonce });

export const CoreToLaneFrame = s.union("type", [
  LaneWelcome,
  LaneAck,
  LaneWrite,
  LaneTtReply,
  LaneCloseTt,
  LaneStop,
  LanePing,
]);
export type CoreToLaneFrame = Infer<typeof CoreToLaneFrame>;
