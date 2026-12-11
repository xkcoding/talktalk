import { isEntityId, notifyRule, type EntityId } from "@talktalk/protocol";

import registry from "../../../../design/system/status.json";

export interface AttentionState {
  readonly entity: EntityId;
  readonly state: string;
  readonly entityLabel: string;
  readonly label: string;
  readonly kind: string;
  readonly notify:
    | "never"
    | "always"
    | { readonly onlyReasons?: readonly string[]; readonly onlyWhen?: readonly string[] };
}

export const attentionStates: readonly AttentionState[] = Object.entries(registry.entities).flatMap(([entity, spec]) =>
  isEntityId(entity)
    ? Object.entries(spec.states).map(([state, value]) => ({
        entity,
        state,
        entityLabel: spec.label === "Bot" ? "助理" : spec.label,
        label: value.label ?? "状态已更新",
        kind: value.kind,
        notify: notifyRule(entity, state),
      }))
    : [],
);
const reasons = new Map(Object.entries(registry.reasons));
export function reasonLabel(entity: string, state: string, reason?: string): string | undefined {
  return reason === undefined ? undefined : reasons.get(`${entity}.${state}.${reason}`);
}
