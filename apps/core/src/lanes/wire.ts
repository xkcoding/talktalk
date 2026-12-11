// The lane-host channel as C7 speaks it: the protocol's frames (C0 `lane/messages.ts`) plus the
// frames C7 needs that C0 does not define yet. They are proposed protocol additions (see the PR):
//   lane host → core: `lane.record` (a journal record of any direction; C0 `lane.journal` carries
//     only `in` lines without a direction), `lane.status` (probe answer and journal availability),
//     `lane.ttDelivery` (an answer reached the waiting `tt ask`, or no call was waiting),
//     `lane.processes` (command tree listing or kill result);
//   core → lane host: `lane.probe`, `lane.processes?` (list or kill the agent's command tree),
//     `lane.startAgent` (start a new agent process for the lane, e.g. a resume).
// Both ends live in this change, so the extension stays private until C0 adopts it.
import {
  LaneAck,
  LaneCloseTt,
  LaneHello,
  LanePing,
  LanePong,
  LaneStop,
  LaneTt,
  LaneTtReply,
  LaneWelcome,
  LaneWrite,
  LaneWriteResult,
  s,
  type Infer,
} from "@talktalk/protocol";

import { decodeRecord, type JournalRecord } from "./journal/record.ts";

const isJournalRecord = (value: unknown): value is JournalRecord => decodeRecord(JSON.stringify(value)) !== undefined;

const pid = s.int({ min: 1 });
const pids = s.array(pid, { max: 4096 });
const requestId = s.int({ min: 0 });

export const LaneRecordFrame = s.object({
  type: s.literal("lane.record"),
  record: s.guard<JournalRecord>(s.unknown(), isJournalRecord, "expected a journal record"),
});
export const LaneStatus = s.object({
  type: s.literal("lane.status"),
  /** The probe's nonce; null for an unsolicited report (journal availability changed). */
  nonce: s.nullable(s.int()),
  laneId: s.id("lane"),
  connEpoch: s.int({ min: 0 }),
  journalHead: s.int({ min: -1 }),
  agentPid: s.nullable(pid),
  agentRunning: s.boolean(),
  journalAvailable: s.boolean(),
});
export const LaneTtDelivery = s.object({
  type: s.literal("lane.ttDelivery"),
  callId: s.id("call"),
  delivered: s.boolean(),
});
export const LaneProcesses = s.object({
  type: s.literal("lane.processes"),
  requestId,
  op: s.enum(["list", "kill"]),
  pids,
});

export const LaneProbe = s.object({ type: s.literal("lane.probe"), nonce: s.int() });
export const LaneProcessesRequest = s.object({
  type: s.literal("lane.processes?"),
  requestId,
  op: s.enum(["list", "kill"]),
});
export const LaneStartAgent = s.object({ type: s.literal("lane.startAgent") });

export const HostFrame = s.union("type", [
  LaneHello,
  LaneRecordFrame,
  LaneTt,
  LaneWriteResult,
  LanePong,
  LaneStatus,
  LaneTtDelivery,
  LaneProcesses,
]);
export type HostFrame = Infer<typeof HostFrame>;

export const CoreFrame = s.union("type", [
  LaneWelcome,
  LaneAck,
  LaneWrite,
  LaneTtReply,
  LaneCloseTt,
  LaneStop,
  LanePing,
  LaneProbe,
  LaneProcessesRequest,
  LaneStartAgent,
]);
export type CoreFrame = Infer<typeof CoreFrame>;

/** A frame without its `type` discriminator, for builders. */
export type FrameOf<F extends { readonly type: string }, T extends F["type"]> = Extract<F, { readonly type: T }>;
