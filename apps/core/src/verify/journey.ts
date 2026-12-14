import { digest } from "../dispatch/digest.ts";
import { OutboxWorker } from "../store/worker.ts";
import { evidenceFiles } from "./evidence.ts";
import { fakeGh } from "./fake-gh.ts";
import type { FinalOptions } from "./final-port.ts";
import { gitFixture } from "./git-fixture.ts";
import { safeGit } from "./git-safe.ts";
import { lifecycle } from "./lifecycle.ts";
import { publish } from "./orchestrator.ts";
import { taskAccept } from "./preflight.ts";
import { rig } from "./verification-rig.ts";

export async function journey() {
  const { repo, lane, baseSha } = await gitFixture();
  const r = await rig({}, undefined, { ...(await digest(lane)), targetSha: baseSha, candidateSha: baseSha }, repo);
  const { store, redactor, control, command, seal, msg } = r;
  const fake = fakeGh(baseSha);
  const git = safeGit(lane);
  const options: FinalOptions = {
    control,
    redactor,
    agent: "codex",
    model: "fixture",
    root: repo + "-verify",
    gh: async (args) => {
      if (args[1] === "list") fake.pr.headRefOid = (await git.remoteTip()) ?? "";
      return fake.gh(args);
    },
    reverify: (c) => seal(0, false, c),
    cleanup: { run: async () => ({ status: "unknown" }), probe: async () => undefined },
  };
  const service = lifecycle(store, () => options);
  const worker = new OutboxWorker(store, { id: "final" });
  const start = async () => {
    const sealed = await seal();
    const result = await store.commit(
      command("verification.result", "module:verification"),
      publish(msg, sealed, redactor),
    );
    if (!result.ok) throw Error(result.error.message);
    const accepted = await taskAccept(
      store,
      command("task.accept"),
      { taskId: msg.attempt.taskId, candidateSha: baseSha, confirmedItemIds: [] },
      evidenceFiles(control, redactor),
      async () => true,
    );
    if (!accepted.ok) throw Error(accepted.error.message);
  };
  const drain = async () => {
    await worker.drain();
    await worker.idle();
    await service.idle();
    if (worker.failures.length) throw worker.failures[0];
  };
  return {
    ...r,
    git,
    fake,
    service,
    options,
    start,
    drain,
    close: () => {
      worker.stop();
      store.close();
    },
  };
}
