import { errorFrom, s } from "@talktalk/protocol";

import { decodeTask, type Location } from "../dispatch/rows.ts";
import type { Store } from "../store/store.ts";
import type { Command } from "../store/types.ts";
import { accept, sealIndex, type Accept } from "./accept.ts";
import type { evidenceFiles } from "./evidence.ts";

export type Preflight = (check: "remote" | "login" | "base", place: Location) => Promise<boolean>;
export async function taskAccept(
  store: Store,
  command: Command,
  args: Accept,
  files: ReturnType<typeof evidenceFiles>,
  check: Preflight,
) {
  const snapshot = store.snapshot(["tasks", "verification"]);
  const t = decodeTask(snapshot.rows.find((r) => r.id === args.taskId));
  const evidence = s.object({ evidenceRef: s.id("evidence") }).decode(t?.row.fields["evidence"]);
  const index = sealIndex.decode(
    snapshot.records.find((r) => r.kind === "evidence.bundle" && evidence.ok && r.id === evidence.value.evidenceRef)
      ?.fields,
  );
  if (
    !t ||
    t.a.state !== "awaiting_review" ||
    !index.ok ||
    command.actor !== "owner" ||
    index.value.candidate.candidateSha !== args.candidateSha
  )
    return store.commit(command, accept(args, ""));
  try {
    files.read(index.value, index.value.candidate);
  } catch {
    return store.commit(command, () => ({
      reject: errorFrom("precondition_failed", "Evidence unavailable", {
        details: { reason: "stale_candidate", expectedSha: index.value.candidate.candidateSha },
      }),
    }));
  }
  for (const step of ["remote", "login", "base"] as const) {
    let ok = false;
    try {
      ok = await check(step, t.place);
    } catch {
      ok = false;
    }
    if (!ok)
      return store.commit(command, () => ({
        reject: { code: "finalize_preflight_failed", message: "Finalize preflight failed", details: { check: step } },
      }));
  }
  return store.commit(command, accept(args, index.value.digest));
}
