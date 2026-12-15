import type { EvidenceId, TaskId } from "@talktalk/protocol";

import type { Candidate } from "../dispatch/domain/done-guard.ts";
import type { Ports } from "../kernel/ports.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { RecordRow } from "../store/types.ts";
import { planChecks, project } from "./checklist.ts";
import { attempts, report, type Verdict } from "./classify.ts";
import { defaultsFor } from "./default-checks.ts";
import { evidenceFiles } from "./evidence.ts";
import { hooksFor, type VerifyHooks } from "./hooks.ts";
import type { gitInputs } from "./inputs.ts";
import { scriptInputs } from "./runner-inputs.ts";
import { runChecks, type RunConfig, type SandboxInput, type SandboxRun } from "./runner.ts";
import { tamper } from "./tamper.ts";

export type Execution = {
  hooks?: VerifyHooks;
  ports: Ports;
  redactor: Redactor;
  control: string;
  config: RunConfig;
  tools: Record<string, string>;
  sandbox: SandboxRun;
  records: readonly RecordRow[];
  repoId: string;
  changeId: string;
  taskId: TaskId;
  candidate: Candidate;
  evidenceRef: EvidenceId;
  checkout: (
    allowCache: boolean,
  ) => Promise<
    Pick<SandboxInput, "dir" | "temp" | "gitAccess"> & { ignoredFilesReused: boolean; dispose: () => Promise<void> }
  >;
};
type Source = Awaited<ReturnType<typeof gitInputs>>;
function prepare(ex: Execution, source: Source) {
  const { baseTasks, candidateTasks, detected, free } = source;
  const { config } = ex;
  const defaults = defaultsFor(
    ex.records,
    ex.repoId,
    free ? undefined : ex.changeId,
    free ? [] : detected,
    config.policy,
  );
  const plan = planChecks(free ? "" : baseTasks, free ? "" : candidateTasks, defaults, config.policy);
  return { source, defaults, plan };
}
export async function verifyCandidate(ex: Execution, load: Source | (() => Promise<Source>), signal: AbortSignal) {
  const { ports, config } = ex;
  const inputs: { ready?: ReturnType<typeof prepare> } = {};
  let ignoredFilesReused = false,
    cleanupFailed = false;
  const verdict = await attempts(async () => {
    signal.throwIfAborted();
    try {
      inputs.ready ??= prepare(ex, typeof load === "function" ? await load() : load);
      signal.throwIfAborted();
      const { plan } = inputs.ready;
      if (!plan.commands.length) return [];
      const allowCache = ![config.prepare ?? "", ...plan.commands].some((command) => /preload|cache/i.test(command));
      const workspace = await ex.checkout(allowCache);
      try {
        ignoredFilesReused ||= workspace.ignoredFilesReused;
        return await runChecks(ports, ex.sandbox, workspace, config, plan.commands, signal, hooksFor(ex));
      } finally {
        try {
          await workspace.dispose();
        } catch {
          // Never replace a completed check with a checkout error.
          cleanupFailed = true;
        }
      }
    } catch {
      signal.throwIfAborted();
      return [
        {
          command: inputs.ready ? "checkout" : "inputs",
          phase: "prepare",
          durationMs: 0,
          exit: null,
          output: inputs.ready
            ? "verification environment unavailable"
            : "verification inputs unavailable or over limit",
          denials: 0,
          timedOut: false,
        },
      ];
    }
  });
  signal.throwIfAborted();
  try {
    return seal(ex, verdict, inputs.ready, ignoredFilesReused, cleanupFailed);
  } catch (error) {
    // Oversize or unsafe candidate data must not prevent a minimal safe report.
    if (!(error instanceof Error && ["Evidence redaction refused", "redaction_limit"].includes(error.message)))
      throw error;
    return seal(
      ex,
      { history: [], results: [], outcome: "infra_fail", incomplete: true },
      undefined,
      ignoredFilesReused,
      cleanupFailed,
    );
  }
}
function seal(
  ex: Execution,
  verdict: Verdict,
  ready: ReturnType<typeof prepare> | undefined,
  ignoredFilesReused: boolean,
  cleanupFailed: boolean,
) {
  const { candidate, redactor, evidenceRef, config } = ex;
  const source = ready?.source;
  const defaults = ready?.defaults ?? defaultsFor([], ex.repoId, undefined, []);
  const plan = ready?.plan ?? planChecks("", "", defaults);
  const free = source?.free ?? false;
  const { passed } = project(plan, verdict);
  const targets = new Set(source?.runnerInputs);
  for (const command of plan.commands) scriptInputs(targets, ".", command);
  const flags = source
    ? tamper({
        tasks: plan.tasks,
        path: source.path,
        passed,
        files: source.files,
        outside: source.outside,
        redactor,
        runnerInputs: targets,
        definitions: config.policy?.checkFiles ?? [],
      })
    : [];
  if (ignoredFilesReused)
    flags.push({ kind: "ignored_files_reused", id: "ignored_files_reused", path: "cache", line: 1 });
  const unavailableFlags = source?.unavailableFlags ?? [];
  if (unavailableFlags.length)
    flags.push({ kind: "diff_unavailable", id: "diff_unavailable", path: "git diff", line: 1 });
  const { checklist } = project(plan, verdict, flags, free, unavailableFlags);
  if (!source) checklist.notices.splice(0, checklist.notices.length, "verification_incomplete", "inputs_unavailable");
  if (cleanupFailed) checklist.notices.push("checkout_cleanup_failed");
  const reviewFlags = flags.map((f) => Object.assign({ type: "tamper_flag" }, f));
  const extra = verdict.incomplete ? [{ id: "verification_incomplete" }] : [];
  const sealed = evidenceFiles(ex.control, redactor).write({
    taskId: ex.taskId,
    candidate,
    evidenceRef,
    verdict,
    baseTasks: source?.baseTasks ?? null,
    configuration: { config, defaults },
    tools: ex.tools,
    flags: [...reviewFlags, ...extra],
    defaultChecks: defaults.defaultChecks,
    defaults: defaults.checks.map((c) => c.command),
    ignoredFilesReused,
    checklist,
    ...(source?.free ? { ...(source.diff === undefined ? {} : { diff: source.diff }), logs: source.logs } : {}),
  });
  return {
    ...sealed,
    checklist,
    flags,
    report: {
      ...report(candidate, evidenceRef, verdict, plan.ids, redactor),
      bundleDigest: sealed.ref.digest,
      free,
      inputsUnavailable: !source,
    },
  };
}
