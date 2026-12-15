import { dirname } from "node:path";

import { registerCandidates } from "../attention/candidate-records.ts";
import { registerAttentionObserver } from "../attention/observer.ts";
import { registerItems } from "../attention/records.ts";
import { move, fence } from "../dispatch/domain/task-machine.ts";
import { testRegistry, fixture } from "../dispatch/fixture.ts";
import { current, decodeTask, update } from "../dispatch/rows.ts";
import { sampleCandidate } from "../dispatch/verification-fixture.ts";
import { handoff } from "../dispatch/verification-port.ts";
import { registerFence } from "../dispatch/worktree.ts";
import { Redactor } from "../secrets/redaction.ts";
import type { Registry } from "../store/registry.ts";
import type { StoreHooks } from "../store/sql.ts";
import { Store } from "../store/store.ts";
import { registerDefaults } from "./default-checks.ts";
import { registerEvidence } from "./evidence.ts";
import { verifyCandidate } from "./verify.ts";

export async function rig(
  hooks: StoreHooks = {},
  extra?: (registry: Registry) => void,
  candidate = sampleCandidate,
  repo?: string,
) {
  const redactor = new Redactor();
  const f = await fixture(hooks, (r) => {
    registerRig(r, redactor);
    extra?.(r);
  });
  const { store, command, ports } = f;
  await f.start(repo, repo ? candidate.headSha : undefined);
  const read = () => {
    const t = decodeTask(store.snapshot(["tasks"]).rows[0]);
    if (!t) throw Error("Missing task");
    return t;
  };
  const id = read().a.taskId;
  const change = async (next?: typeof candidate) => {
    const result = await store.commit(command("setup"), (ctx) => {
      const t = current(ctx, id);
      if (!t) throw Error("Missing task");
      return {
        result: {},
        ...(next ? handoff(t, next) : update(t, move(t.a, "running"), "fixture", { turnComplete: true, connEpoch: 1 })),
      };
    });
    if (!result.ok) throw Error(result.error.message);
  };
  await change();
  await change(candidate);
  const msg = { attempt: fence(read().a), candidate };
  const control = dirname(store.path);
  const seal = async (
    exit: number | "unavailable" = 0,
    free = false,
    sha = candidate,
    manual = false,
    recording?: { tasks: string; candidate: string },
    ignoredFilesReused = false,
  ) =>
    verifyCandidate(
      {
        ports,
        control,
        redactor,
        config: { timeoutMs: 100 },
        tools: { bun: Bun.version },
        sandbox: async () => {
          if (exit === "unavailable") throw Error("Sandbox unavailable");
          return { exit, output: "result", denials: 0 };
        },
        records: store.snapshot(["verification"]).records,
        repoId: "repo",
        changeId: "example",
        taskId: id,
        candidate: sha,
        evidenceRef: ports.ids.id("evidence"),
        checkout: () =>
          Promise.resolve({ dir: control, temp: control, ignoredFilesReused, dispose: () => Promise.resolve() }),
      },
      {
        free,
        path: "tasks.md",
        baseTasks:
          recording?.tasks ??
          (manual
            ? Array.from({ length: 9 }, (_, i) => "- [ ] " + i + " manual: read").join("\n")
            : "- [ ] 1 Verify: `tsc`"),
        candidateTasks:
          recording?.candidate ??
          (manual
            ? Array.from({ length: 9 }, (_, i) => "- [ ] " + i + " manual: read").join("\n")
            : "- [x] 1 Verify: `tsc`"),
        diff: "changes",
        unavailableFlags: [],
        logs: "log record",
        runnerInputs: new Set<string>(),
        detected: [],
        files: [],
        outside: { worktree: "/lane", writes: [], snapshots: [] },
      },
      new AbortController().signal,
    );
  function reopen() {
    const registry = testRegistry();
    registerRig(registry, redactor);
    extra?.(registry);
    return Store.open({ path: f.path, ports, registry });
  }
  return { ...f, reopen, msg, read, control, redactor, seal, change };
}

function registerRig(r: Registry, redactor: Redactor) {
  registerFence(r);
  registerItems(r);
  registerCandidates(r);
  registerAttentionObserver(r, redactor);
  registerDefaults(r);
  registerEvidence(r);
}
