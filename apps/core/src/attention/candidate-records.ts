import { ENTITY_IDS, s, type Infer } from "@talktalk/protocol";

import type { Registry } from "../store/registry.ts";
import { recordTableSql } from "../store/schema.ts";
import type { RecordRow } from "../store/types.ts";
import { registerCiObservations } from "./ci-observation.ts";
import { registerEpisodes } from "./episode.ts";

export const CANDIDATE_KIND = "notification.candidate";
const schema = s.object({
  key: s.string({ max: 1024 }),
  entity: s.enum(ENTITY_IDS),
  id: s.string({ max: 256 }),
  state: s.string({ max: 128 }),
  since: s.timestamp(),
  episode: s.optional(s.int({ min: 1 })),
  ciEvent: s.optional(s.int({ min: 1 })),
  outcome: s.optional(s.string({ max: 32 })),
  reason: s.optional(s.string({ max: 128 })),
  displayName: s.string({ max: 4000 }),
  status: s.enum(["pending", "claimed", "posted", "suppressed", "expired", "exhausted"]),
  attempts: s.int({ min: 0, max: 3 }),
  epoch: s.int({ min: 0 }),
  leaseUntil: s.int({ min: 0 }),
  permissionEpoch: s.optional(s.string({ max: 256 })),
  permissionRevision: s.optional(s.int({ min: 0 })),
  nextAt: s.optional(s.int({ min: 0 })),
  result: s.optional(
    s.enum([
      "posted",
      "permission_denied",
      "permission_not_determined",
      "poster_unavailable",
      "poster_timeout",
      "failed",
    ]),
  ),
});
export type Candidate = Infer<typeof schema>;

export function registerCandidates(registry: Registry): void {
  registerCiObservations(registry);
  registerEpisodes(registry);
  registry.registerMigrations("notification", [{ version: 1, sql: recordTableSql("notification_candidates") }]);
  registry.registerRecordKind({
    kind: CANDIDATE_KIND,
    table: "notification_candidates",
    topic: "notification_candidates",
  });
}
export function readCandidate(row: RecordRow): Candidate {
  const value = schema.decode(row.fields["candidate"]);
  if (!value.ok || value.value.key !== row.id) throw new TypeError("invalid notification candidate");
  return value.value;
}
