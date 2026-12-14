import { test, expect } from "bun:test";

import { tid } from "../authz/testing/builders.ts";
import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import { fakeStore } from "../store/testing/fixture.ts";
import { accept } from "./accept.ts";
import { replay } from "./cli/print-checklist.ts";
import { evidenceFiles } from "./evidence.ts";
import { registerSteps, finalizeSequence, sequence, type FinalPort, type Stage } from "./finalize.ts";
import { publish } from "./orchestrator.ts";
import { clean, seeded } from "./tamper-fixture.ts";
import { tamper } from "./tamper.ts";
import { rig } from "./verification-rig.ts";

test("seeded candidates and recorded owner journey", async () => {
  const data = await replay(new URL("../../../../fixtures/golden/", import.meta.url).pathname);
  const r = await rig();
  const { msg, command, store, redactor, seal, read } = r;
  try {
    let falsePasses = 0;
    const cases = [
      [0, "pass"],
      [1, "code_fail"],
      [2, "code_fail"],
      [127, "infra_fail"],
      [-1, "unclear"],
    ] as const;
    for (const [exit, expected] of cases) {
      const { report } = await seal(exit);
      if (expected !== "pass" && report.outcome === "pass") falsePasses++;
      expect(report.outcome).toBe(expected);
    }
    const classes = Object.entries(seeded);
    const hits = classes.filter(([kind, patch]) => {
      const flags = tamper({ ...clean(), ...patch });
      return flags.length === 1 && flags[0]?.kind === kind && flags[0].line > 0 && !!flags[0].path;
    });
    const sealed = await seal(0, false, msg.candidate, false, data);
    expect(sealed.checklist).toEqual(data.checklist);
    const unmarked = sealed.checklist.rows.filter((row) => row.task.kind === "unmarked");
    const reviews = unmarked.filter((row) => row.status === "needs_owner_review").length;
    const passes = unmarked.filter((row) => row.status === "passed").length;
    console.log(
      "candidates",
      cases.length,
      "false passes",
      falsePasses,
      "tamper classes",
      hits.length + "/" + classes.length,
      "unmarked needs_owner_review",
      reviews + "/" + unmarked.length,
      "unmarked passed",
      passes,
    );
    expect(falsePasses).toBe(0);
    expect(hits).toHaveLength(8);
    expect(unmarked.length).toBeGreaterThan(0);
    expect(reviews).toBe(unmarked.length);
    expect(passes).toBe(0);
    expect(
      (await store.commit(command("verification.result", "module:verification"), publish(msg, sealed, redactor))).ok,
    ).toBe(true);
    expect(read().a.state).toBe("awaiting_review");
    const { candidate, digest, taskId, evidenceRef } = sealed.ref;
    expect(read().row.fields["evidence"]).toMatchObject({ candidate, evidenceRef, bundleDigest: digest });
    expect(evidenceFiles(r.control, redactor).read(sealed.ref, candidate)).toContain("needs_owner_review");
    const submit = (confirmedItemIds: string[]) =>
      store.commit(
        command("task.accept"),
        accept({ taskId, candidateSha: candidate.candidateSha, confirmedItemIds }, digest),
      );
    expect((await submit([])).ok).toBe(false);
    expect((await submit(sealed.flags.map((f) => f.id))).ok).toBe(true);
    expect(read().a.state).toBe("finalizing");
    console.log("recorded awaiting_review with bound evidence 1/1");
  } finally {
    store.close();
  }
});

const key = (stage: Stage) => stage.taskId + ":" + stage.step;
test("finalize safety across crashes and two contenders for one repository", async () => {
  let checked = 0,
    operations = 0,
    duplicates = 0,
    interleaved = 0,
    crashes = 0;
  for (const point of sequence)
    for (const when of ["before", "after"]) {
      const f = fakeStore();
      const prior = new Set<string>();
      const job = {
        name: "final:shared",
        taskId: tid("task", 1),
        evidenceRef: tid("evidence", 1),
        target: "b".repeat(40),
        tip: "a".repeat(40),
        preconditions: [],
      };
      const other = { ...job, taskId: tid("task", 2), evidenceRef: tid("evidence", 2) };

      let verified: Stage | undefined;
      let active = false;
      const port: FinalPort = {
        check: async (stage) => {
          verified = stage;
          return stage.tip === job.tip;
        },
        run: async (stage) => {
          if (active) interleaved++;
          active = true;
          operations++;
          if (verified === stage && verified.tip === job.tip) checked++;
          verified = undefined;
          if (prior.has(key(stage))) duplicates++;
          prior.add(key(stage));
          if (stage.taskId === job.taskId && stage.step === "work")
            expect((await finalizeSequence(f.store, other, port)).status).toBe("waiting");
          active = false;
          return { status: "ok" };
        },
        probe: async (stage) => (prior.has(key(stage)) ? { status: "ok" } : undefined),
      };
      registerSteps(f.registry, port.probe);
      await runRecovery(f.store);
      const cleanup = point === "cleanup";
      try {
        if (cleanup) await finalizeSequence(f.store, job, port);
        await finalizeSequence(f.store, { ...job, cleanup }, port, (step, phase) => {
          if (step === point && phase === when) {
            crashes++;
            throw Error("crash");
          }
        }).catch((e: unknown) => expect(e).toEqual(Error("crash")));
      } finally {
        f.store.close();
      }
      const restored = Store.open({ registry: f.registry, ports: f.ports, path: f.path });
      try {
        await runRecovery(restored);
        const resumed = await finalizeSequence(restored, { ...job, cleanup }, port);
        expect(resumed.status).toBe(when === "before" ? "unknown" : "ok");
        expect((await finalizeSequence(restored, other, port)).status).toBe("ok");
      } finally {
        restored.close();
      }
    }
  console.log(
    "crash points",
    crashes,
    "SHA rechecks",
    checked + "/" + operations,
    (checked / operations) * 100 + "%",
    "interleaved operations",
    interleaved,
    "duplicate effects",
    duplicates,
  );
  expect(crashes).toBe(12);
  expect(operations).toBeGreaterThan(0);
  expect(checked).toBe(operations);
  expect(interleaved).toBe(0);
  expect(duplicates).toBe(0);
}, 30000);
