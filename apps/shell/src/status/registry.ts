import {
  COUNTERS,
  ENTITIES,
  KINDS,
  MOTIONS,
  REASONS,
  RISKS,
  STATUS,
  type CounterId,
  type EntityId,
  type Glyph,
  type GlyphName,
  type Kind,
  type KindId,
  type MotionId,
  type ReasonCode,
  type ReasonOf,
  type RiskId,
  type Spec,
  type StatusKey,
  type Where,
} from "../../../../design/system/status.ts";

export {
  COUNTERS,
  ENTITIES,
  KINDS,
  MOTIONS,
  REASONS,
  RISKS,
  STATUS,
  type CounterId,
  type EntityId,
  type Glyph,
  type GlyphName,
  type Kind,
  type KindId,
  type MotionId,
  type ReasonCode,
  type ReasonOf,
  type RiskId,
  type Spec,
  type StatusKey,
  type Where,
};

export function specOf(key: StatusKey): Spec {
  return STATUS[key];
}

export function labelOf(key: StatusKey): string {
  return specOf(key).label ?? "";
}

export function reasonOf(code: string): string {
  const map: Readonly<Record<string, string>> = REASONS;
  return map[code] ?? "";
}

export function aggregate<K extends StatusKey = StatusKey>(keys: readonly K[]): K | null {
  let best: K | null = null;
  for (const key of keys) {
    if (best === null || KINDS[specOf(key).kind].priority < KINDS[specOf(best).kind].priority) {
      best = key;
    }
  }
  return best;
}
