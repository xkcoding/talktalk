import { s } from "@talktalk/protocol";

import type { StateRow } from "../store/types.ts";
import type { AttentionState } from "./catalogue.ts";

const prSchema = s.object({ ci: s.string({ max: 32 }) });
export function shouldNotify(spec: AttentionState, row: StateRow): { notify: boolean; unknown: readonly string[] } {
  if (typeof spec.notify === "string") return { notify: spec.notify === "always", unknown: [] };
  const unknown = (spec.notify.onlyWhen ?? []).filter((predicate) => predicate !== "ci_green");
  const pr = prSchema.decode(row.fields["pr"]);
  return {
    notify:
      unknown.length > 0 ||
      (spec.notify.onlyReasons ?? []).includes(row.reason ?? "") ||
      ((spec.notify.onlyWhen ?? []).includes("ci_green") && pr.ok && pr.value.ci === "green"),
    unknown,
  };
}
