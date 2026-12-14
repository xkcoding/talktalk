import { digest } from "../dispatch/digest.ts";
import { run } from "../dispatch/git.ts";
import { decodeTask } from "../dispatch/rows.ts";
import { runRecovery } from "../store/recovery.ts";
import { OutboxWorker } from "../store/worker.ts";
import { evidenceFiles } from "./evidence.ts";
import { fakeGh } from "./fake-gh.ts";
import type { FinalOptions } from "./final-port.ts";
import { gitFixture } from "./git-fixture.ts";
import { safeGit } from "./git-safe.ts";
import { noHooks } from "./hooks.ts";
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
    stopLane: async () => {
      throw Error("Unexpected cleanup");
    },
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

export async function restartFinal(stop: "archive" | "push", inconclusive = false) {
  const r = await journey();
  const { repo, branch } = r.read().place;
  const remote = repo + ".git";
  const reflog = remote + "/logs/refs/heads/" + branch;
  const runs: string[] = [];
  let stopped = false;
  r.options.hooks = {
    ...noHooks,
    finalStep(step, when) {
      if (when === "before") runs.push(step);
      else if (step === stop) {
        stopped = true;
        r.close();
        throw Error("stopped");
      }
    },
  };
  try {
    if (!(await run(remote, ["git", "config", "core.logAllRefUpdates", "true"])).ok) throw Error("No reflog");
    await r.start();
    r.service.start(r.msg.attempt.taskId);
    await r.service.idle().catch((error: unknown) => {
      if (!stopped) throw error;
    });
    if (!stopped) throw Error("Driver missed stop");
  } finally {
    if (!stopped) r.close();
  }
  const restored = r.reopen();
  const options = {
    ...r.options,
    hooks: {
      ...noHooks,
      archiveProbeInconclusive: () => inconclusive,
      finalStep(step: string, when: string) {
        if (when === "before") runs.push(step);
      },
    },
  };
  const driver = lifecycle(restored, () => options);
  const read = () => decodeTask(restored.snapshot(["tasks"]).rows[0]);
  async function resume() {
    const pending = restored.outbox.inFlight().filter((row) => row.type === "verification.final");
    if (pending.length !== 1 || !pending[0]?.serialKey?.endsWith(":" + stop)) throw Error("Missing interrupted step");
    await runRecovery(restored);
    driver.recover();
    await driver.idle();
  }
  return { ...r, read, restored, driver, resume, runs, reflog, options };
}
