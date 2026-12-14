import { fields, s, type TaskId } from "@talktalk/protocol";

import { decodeTask } from "../dispatch/rows.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { Store } from "../store/store.ts";
import type { Gh } from "./push-pr.ts";

const runs = s.array(s.object({ databaseId: s.int({ min: 1 }), headSha: fields.sha }), { max: 10 });
export async function ciLog(store: Store, id: TaskId, gh: Gh, redactor: Redactor) {
  const t = decodeTask(store.snapshot(["tasks"]).rows.find((r) => r.id === id));
  const tip = fields.sha.decode(t?.row.fields["pushedSha"]);
  if (
    !t ||
    t.a.state !== "awaiting_merge" ||
    t.a.reason !== "ci_failed" ||
    !tip.ok ||
    t.row.fields["observedHead"] !== tip.value
  )
    throw Error("CI result no longer current");
  const list = runs.decode(
    JSON.parse(
      await gh([
        "run",
        "list",
        "--commit",
        tip.value,
        "--status",
        "failure",
        "--limit",
        "10",
        "--json",
        "databaseId,headSha",
      ]),
    ),
  );
  if (!list.ok) throw Error("Invalid CI runs");
  const run = list.value.find((v) => v.headSha === tip.value);
  if (!run) return "";
  const raw = await gh(["run", "view", String(run.databaseId), "--log-failed"]);
  if (store.snapshot(["tasks"]).rows.find((r) => r.id === id)?.version !== t.row.version)
    throw Error("CI result changed");
  return redactor.text(raw).slice(-4000);
}
