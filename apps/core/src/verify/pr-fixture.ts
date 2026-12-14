import { move } from "../dispatch/domain/task-machine.ts";
import { current, update } from "../dispatch/rows.ts";
import { accept } from "./accept.ts";
import { publish } from "./orchestrator.ts";
import { rig } from "./verification-rig.ts";

export async function awaitingMerge() {
  const r = await rig();
  const { store, msg, redactor, command } = r;
  const sealed = await r.seal();
  const id = msg.attempt.taskId;
  const tip = msg.candidate.candidateSha;
  const result = await store.commit(
    command("verification.result", "module:verification"),
    publish(msg, sealed, redactor),
  );
  if (!result.ok) throw Error(result.error.code);
  const accepted = await store.commit(
    command("task.accept"),
    accept({ taskId: id, candidateSha: tip, confirmedItemIds: [] }, sealed.ref.digest),
  );
  if (!accepted.ok) throw Error(accepted.error.code);
  const opened = await store.commit(command("fixture"), (ctx) => {
    const t = current(ctx, id);
    if (!t) throw Error();
    return {
      result: {},
      ...update(t, move(t.a, "awaiting_merge"), "fixture", {
        pr: { number: 7, ci: "pending" },
        pushedSha: tip,
        archiveSha: tip,
      }),
    };
  });
  if (!opened.ok) throw Error(opened.error.code);
  return { ...r, id, tip };
}
