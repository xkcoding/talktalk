import { test, expect } from "bun:test";

import { tid } from "../authz/testing/builders.ts";
import { sampleCandidate, verifying } from "../dispatch/verification-fixture.ts";
import { verificationResult } from "../dispatch/verification-port.ts";
import { Redactor } from "../secrets/redaction.ts";
import { planChecks, project } from "./checklist.ts";
import { attempts, report, classify } from "./classify.ts";
import { defaultsFor } from "./default-checks.ts";
import type { Result } from "./runner.ts";

const check = (patch: Partial<Result> = {}): Result => ({
  command: "tsc",
  phase: "check",
  exit: 0,
  denials: 0,
  durationMs: 1,
  output: "bad type",
  timedOut: false,
  ...patch,
});
test.each([
  [{}, "pass"],
  [{ denials: 1, exit: 1 }, "code_fail"],
  [{ denials: 1, exit: 0 }, "pass"],
  [{ exit: 2 }, "code_fail"],
  [{ exit: 127 }, "code_fail"],
  [{ exit: null }, "code_fail"],
  [{ timedOut: true }, "code_fail"],
  [{ phase: "prepare", exit: 1 }, "infra_fail"],
  [{ exit: -1 }, "unclear"],
] as const)("exit %j -> %s", (input, outcome) => expect(classify([check(input)])).toBe(outcome));
const redactor = new Redactor();
const build = async (exit: number) =>
  report(
    sampleCandidate,
    tid("evidence", 1),
    await attempts(() => Promise.resolve([check({ exit })])),
    new Map([["tsc", ["2.2"]]]),
    redactor,
  );
test("code failures are independent of the dispatch budget", async () => {
  const reports = await Promise.all(
    [0, 2].map(async (used) => {
      const context = { used, candidate: sampleCandidate };
      return report(
        context.candidate,
        tid("evidence", 1),
        await attempts(() => Promise.resolve([check({ exit: 1 })])),
        new Map([["tsc", ["2.2"]]]),
        redactor,
      );
    }),
  );
  expect(reports[0]).toEqual(reports[1]);
  expect(reports[0]).toMatchObject({
    outcome: "code_fail",
    failureClass: "tests",
    taskIds: ["2.2"],
    summary: "2.2 bad type",
  });
  for (const path of new Bun.Glob("**/*.ts").scanSync({ cwd: import.meta.dir, absolute: true })) {
    if (!path.endsWith(".test.ts")) expect(await Bun.file(path).text()).not.toMatch(/fix[-_]?rounds?|["']used["']/i);
  }
});
test.each([
  [127, 1, "running"],
  [-1, 1, "outcome_unknown"],
] as const)("dispatch handles final exit %i", async (exit, count, state) => {
  const verdict = await attempts(() => Promise.resolve([check({ exit })]));
  expect(verdict.history).toHaveLength(count);
  expect(verdict.incomplete).toBe(false);
  const { a, store, command, read } = await verifying();
  try {
    const r = await store.commit(
      command("verification.result", "module:verification"),
      verificationResult(a.taskId, a.attemptId, await build(exit), redactor),
    );
    expect(r.ok).toBe(true);
    expect(read()?.state).toBe(state);
    if (exit === -1) expect(read()?.reason).toBe("verify_unclear");
  } finally {
    store.close();
  }
});

test("empty and prepare-only runs cannot pass", () => {
  expect(classify([])).toBe("infra_fail");
  expect(classify([check({ phase: "prepare" })])).toBe("infra_fail");
});

test.each([0, 1])("candidate denial with exit %i reaches review or the fix loop without retry", async (exit) => {
  const verdict = await attempts(async () => [check({ denials: 2, exit })]);
  expect(verdict.history).toHaveLength(1);
  const plan = planChecks("", "", defaultsFor([], "repo", "example", []));
  expect(project(plan, verdict).checklist.notices).toContain("sandbox_denials");
  const result = report(sampleCandidate, tid("evidence", 1), verdict, new Map(), redactor);
  expect(result.incomplete).toBe(false);
  if (exit) expect(result.summary).toContain("sandbox_denials=2");
});

test("missing denial count stays visible even with a measured denial on another check", async () => {
  const verdict = await attempts(async () => [
    check({ exit: 1, denials: null }),
    check({ command: "lint", denials: 1 }),
  ]);
  const plan = planChecks("", "", defaultsFor([], "repo", "example", []));
  const notices = project(plan, verdict).checklist.notices;
  expect(notices).toContain("denial_count_unavailable");
  expect(notices).toContain("sandbox_denials");
  const result = report(sampleCandidate, tid("evidence", 1), verdict, new Map(), redactor);
  expect(result.outcome).toBe("code_fail");
  expect(result.summary).toContain("denial_count_unavailable");
});
