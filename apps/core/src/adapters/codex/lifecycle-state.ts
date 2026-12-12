import type { EffectId } from "@talktalk/protocol";

import {
  checkOrigin,
  refuse,
  type EffectContext,
  type InFlightEffect,
  type OpResult,
  type SessionIdentity,
} from "../contract.ts";
import { wireId } from "./content-events.ts";
import { ItemTracker, type ItemCheckpoint } from "./item-tracker.ts";
import { sameSession } from "./request-state.ts";

export class LifecycleState {
  readonly items = new ItemTracker();
  readonly completedTurns = new Set<string>();
  readonly effects = new Map<EffectId, InFlightEffect>();
  readonly usedEffects = new Set<EffectId>();
  threadId: string | undefined;
  notifiedThreadId: string | undefined;
  turnId: string | undefined;
  responseTurnId: string | undefined;
  started = false;
  starting = false;
  requested = false;
  closed = false;
  broken = false;
  offset = -1;
}
export interface LifecycleCheckpoint {
  readonly settings?: import("./settings-fence.ts").SettingsCheckpoint | undefined;
  readonly pendingMessageText?: boolean;
  readonly identity: SessionIdentity;
  readonly policy: string;
  readonly threadId: string | undefined;
  readonly notifiedThreadId: string | undefined;
  readonly turnId: string | undefined;
  readonly responseTurnId: string | undefined;
  readonly started: boolean;
  readonly requested: boolean;
  readonly closed: boolean;
  readonly broken: boolean;
  readonly offset: number;
  readonly items: ItemCheckpoint;
  readonly completedTurns: readonly string[];
  readonly effects: readonly InFlightEffect[];
  readonly usedEffects: readonly EffectId[];
}
export function checkpoint(state: LifecycleState, identity: SessionIdentity, policy: string): LifecycleCheckpoint {
  return structuredClone({
    identity,
    policy,
    threadId: state.threadId,
    notifiedThreadId: state.notifiedThreadId,
    turnId: state.turnId,
    responseTurnId: state.responseTurnId,
    started: state.started,
    requested: state.requested,
    closed: state.closed,
    broken: state.broken,
    offset: state.offset,
    items: state.items.checkpoint(),
    completedTurns: [...state.completedTurns],
    effects: [...state.effects.values()],
    usedEffects: [...state.usedEffects],
  });
}
const mismatch = () => refuse("invalid_origin", "live_checkpoint_mismatch");
export function restoreLifecycle(
  saved: LifecycleCheckpoint,
  identity: SessionIdentity,
  policy: string,
): OpResult<LifecycleState> {
  if (
    !sameSession(saved.identity, identity) ||
    saved.policy !== policy ||
    !saved.started ||
    saved.broken ||
    !wireId(saved.threadId) ||
    !Number.isSafeInteger(saved.offset) ||
    saved.offset < -1 ||
    saved.completedTurns.length > 100_000 ||
    saved.usedEffects.length > 100_000 ||
    saved.effects.length > 1024 ||
    saved.completedTurns.some((id) => !wireId(id)) ||
    new Set(saved.usedEffects).size !== saved.usedEffects.length ||
    new Set(saved.effects.map((effect) => effect.outboxId)).size !== saved.effects.length ||
    saved.effects.some(
      (effect) =>
        !saved.usedEffects.includes(effect.outboxId) ||
        effect.op !== "send" ||
        (effect.outcome !== "written" && effect.outcome !== "unknown"),
    ) ||
    (saved.turnId !== undefined && (!wireId(saved.turnId) || saved.completedTurns.includes(saved.turnId))) ||
    (saved.responseTurnId !== undefined && !wireId(saved.responseTurnId)) ||
    (saved.notifiedThreadId !== undefined && saved.notifiedThreadId !== saved.threadId)
  )
    return mismatch();
  const state = new LifecycleState();
  if (!state.items.restore(saved.items)) return mismatch();
  state.threadId = saved.threadId;
  state.notifiedThreadId = saved.notifiedThreadId;
  state.turnId = saved.turnId;
  state.responseTurnId = saved.responseTurnId;
  state.started = true;
  state.requested = saved.requested || saved.effects.length > 0;
  state.offset = saved.offset;
  for (const id of saved.completedTurns) state.completedTurns.add(id);
  for (const id of saved.usedEffects) state.usedEffects.add(id);
  for (const effect of saved.effects) state.effects.set(effect.outboxId, structuredClone(effect));
  return { ok: true, value: state };
}

export function precheckLifecycle(
  state: LifecycleState,
  identity: SessionIdentity,
  ctx: EffectContext,
): OpResult<never> | undefined {
  if (state.closed) return refuse("transport_lost", "lifecycle_closed");
  const invalid = checkOrigin(identity, ctx);
  if (invalid !== undefined) return { ok: false, refusal: invalid };
  if (state.usedEffects.has(ctx.outboxId)) return refuse("busy", "effect_already_submitted");
  if (state.usedEffects.size >= 100_000) return refuse("busy", "lifecycle_effect_limit");
  return undefined;
}
