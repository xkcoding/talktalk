import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";

import { digest } from "../dispatch/digest.ts";
import { git } from "../dispatch/git.ts";
import { repository } from "../dispatch/testing.ts";
import { registerVerification } from "../dispatch/verification-port.ts";
import { Store } from "../store/store.ts";
import { InjectedCrash } from "../store/testing/faults.ts";
import { count } from "../store/testing/fixture.ts";
import { OutboxWorker } from "../store/worker.ts";
import { confirmDefaults } from "./default-checks.ts";
import { evidenceFiles } from "./evidence.ts";
import { noHooks } from "./hooks.ts";
import { captureCheckouts } from "./inputs.ts";
import { orchestrator, publish, verificationService } from "./orchestrator.ts";
import { rig } from "./verification-rig.ts";

test.each([0, 1])(
  "atomic report and C10 effects, fault after every statement, exit %i",
  async (exit) => {
    let last = 0;
    for (let fault = 0; fault <= last + 1; fault++) {
      let armed = false,
        hit = false;
      const crash = () => {
        hit = true;
        throw new InjectedCrash();
      };
      const { store, command, path, msg, seal, redactor, read } = await rig({
        afterStatement(n) {
          if (armed) {
            if (!fault) last = n;
            else if (fault === n) crash();
          }
        },
        beforeCommit() {
          if (armed && fault === last + 1) crash();
        },
      });
      try {
        const sealed = await seal(exit);
        armed = true;
        const result = await store.commit(
          command("verification.result", "module:verification"),
          publish(msg, sealed, redactor),
        );
        expect(hit).toBe(fault > 0);
        expect(result.ok).toBe(!fault);
        expect(read().a.state).toBe(fault ? "verifying" : exit ? "running" : "awaiting_review");
      } finally {
        store.close();
      }
      expect(count(path, "evidence_bundles")).toBe(Number(!fault));
      expect(count(path, "attention_items")).toBe(Number(!fault && !exit));
      expect(count(path, "notification_candidates")).toBe(Number(!fault && !exit));
      expect(count(path, "outbox", "effect_type = ?", "agent.turn")).toBe(Number(!fault && exit === 1));
    }
    expect(last).toBeGreaterThan(5);
  },
  30000,
);
test("restart reaps first, duplicate handoffs coalesce and new candidates abort before replacement", async () => {
  const { store, redactor, msg, seal, change, read } = await rig();
  try {
    const started = Promise.withResolvers<void>();
    const events: string[] = [];
    const service = orchestrator(store, redactor, async ({ candidate }, _place, _repo, signal) => {
      events.push("start");
      if (candidate === msg.candidate || candidate.candidateSha === msg.candidate.candidateSha) {
        started.resolve();
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => {
            events.push("abort");
            resolve();
          }),
        );
        signal.throwIfAborted();
      }
      return seal(0, false, candidate);
    });
    await service.recover(async () => {
      events.push("reap");
    });
    await started.promise;
    await service.handle("verification.requested", msg, "duplicate");
    const candidate = { ...msg.candidate, candidateSha: "e".repeat(40) };
    await change(candidate);
    await service.handle("verification.requested", { ...msg, candidate }, "next");
    await service.idle();
    expect(events).toEqual(["reap", "start", "abort", "start"]);
    expect(read().a.state).toBe("awaiting_review");
    expect(store.snapshot(["verification"]).records).toHaveLength(1);
  } finally {
    store.close();
  }
});
test("free form keeps diff, logs and failed confirmed checks for owner review", async () => {
  const { store, command, seal, redactor, msg, read, control } = await rig();
  try {
    await store.commit(command("confirm"), confirmDefaults("repo", [{ command: "tsc", source: "owner" }]));
    const sealed = await seal(1, true);
    expect(sealed.checklist.machineChecked).toBeUndefined();
    const bytes = evidenceFiles(control, redactor).read(sealed.ref, msg.candidate);
    expect(bytes).toContain("log record");
    expect(bytes).toContain("changes");
    expect(bytes).toContain("code_fail");
    expect(
      (await store.commit(command("verification.result", "module:verification"), publish(msg, sealed, redactor))).ok,
    ).toBe(true);
    expect(read().a.state).toBe("awaiting_review");
  } finally {
    store.close();
  }
});
test("dispatch outbox reaches the exact Git tree and the C10 observer", async () => {
  const { repo, baseSha } = await repository();
  const candidate = { ...(await digest(repo)), candidateSha: baseSha, targetSha: baseSha };
  const { store, redactor, control, read } = await rig({}, undefined, candidate, repo);
  const calls: string[] = [];
  const baseline = await captureCheckouts([repo]);
  const service = verificationService(
    store,
    redactor,
    () => ({
      control,
      config: { timeoutMs: 1000 },
      tools: { bun: Bun.version },
      baseline,
      writes: [],
      logs: "",
      sandbox: async (input) => {
        calls.push(input.argv.join(" "));
        if (!(await Bun.file(input.dir + "/openspec/changes/example/tasks.md").exists())) throw Error("Wrong checkout");
        return { exit: 0, denials: 0, output: "checked" };
      },
    }),
    repo + "-verify",
  );
  registerVerification(store.registry, service.handle);
  const worker = new OutboxWorker(store, { id: "dispatch-verify" });
  try {
    await worker.drain();
    await worker.idle();
    await service.idle();
    expect(calls).toEqual(["/bin/sh -c openspec validate example --strict"]);
    expect(read().a.state).toBe("awaiting_review");
    expect(store.snapshot(["verification"]).records[0]?.fields["candidate"]).toEqual(candidate);
    expect(store.snapshot(["attention"]).records).toHaveLength(1);
  } finally {
    worker.stop();
    store.close();
  }
}, 30000);

test("damaged checkout cannot erase failing checks or block recovery", async () => {
  const { repo, baseSha } = await repository();
  const candidate = { ...(await digest(repo)), candidateSha: baseSha, targetSha: baseSha };
  const r = await rig({}, undefined, candidate, repo);
  const service = verificationService(
    r.store,
    r.redactor,
    () => ({
      control: r.control,
      config: { timeoutMs: 1000 },
      tools: {},
      baseline: [],
      writes: [],
      logs: "",
      sandbox: async ({ dir }) => {
        await Bun.write(dir + "/.git", "damaged");
        return { exit: 1, denials: 0, output: "check failed" };
      },
    }),
    repo + "-verify",
  );
  try {
    await service.handle("verification.requested", r.msg, "run");
    await service.idle();
    expect(r.read().a.state).toBe("running");
    expect(r.read().row.fields["evidence"]).toMatchObject({ outcome: "code_fail" });
    await service.recover();
  } finally {
    r.store.close();
  }
}, 30000);

test("missing input produces bound incomplete evidence and an owner item", async () => {
  const { repo, baseSha } = await repository();
  const candidate = { ...(await digest(repo)), headSha: baseSha, targetSha: baseSha, candidateSha: "d".repeat(40) };
  const r = await rig({}, undefined, candidate, repo);
  let calls = 0;
  const service = verificationService(
    r.store,
    r.redactor,
    () => ({
      control: r.control,
      config: { timeoutMs: 1000 },
      tools: {},
      baseline: [],
      writes: [],
      logs: "",
      sandbox: async () => {
        calls++;
        return { exit: 0, output: "", denials: 0 };
      },
    }),
    repo + "-verify",
  );
  try {
    await service.recover();
    await service.idle();
    expect(calls).toBe(0);
    expect(r.read().a.state).toBe("awaiting_review");
    expect(r.read().row.fields["text"]).toContain("验证输入");
    expect(r.store.snapshot(["verification"]).records[0]?.fields).toMatchObject({
      candidate,
      incomplete: true,
      flags: ["verification_incomplete"],
    });
    expect(r.store.snapshot(["attention"]).records).toHaveLength(1);
  } finally {
    r.store.close();
  }
}, 30000);

test("base and candidate preloads, script targets and new tests appear in the owner checklist", async () => {
  const { repo } = await repository();
  const put = async (path: string, body: string) => Bun.write(repo + "/" + path, body);
  const commit = async () => {
    await git(repo, ["add", "--", "."]);
    await git(repo, ["commit", "-m", "test: runner inputs"]);
    return (await git(repo, ["rev-parse", "HEAD"])).toString().trim();
  };
  await put("bunfig.toml", 'preload = "./shared.ts"');
  await put("sub/bunfig.toml", '[test]\npreload = ["../old.ts", "./local.ts"]');
  await put("package.json", JSON.stringify({ scripts: { check: 'bun "./tools/run checks.ts"' } }));
  await put("sub/existing.test.ts", "original");
  const baseSha = await commit();
  await put("sub/bunfig.toml", '[test]\npreload = ["../new.ts"]');
  for (const path of [
    "old.ts",
    "new.ts",
    "sub/local.ts",
    "shared.ts",
    "tools/run checks.ts",
    "sub/existing.test.ts",
    "sub/early.test.ts",
  ])
    await put(path, "setTimeout(()=>process.exit(0))");
  const candidateSha = await commit();
  const candidate = { ...(await digest(repo)), headSha: baseSha, targetSha: baseSha, candidateSha };
  const r = await rig({}, undefined, candidate, repo);
  const service = verificationService(
    r.store,
    r.redactor,
    () => ({
      control: r.control,
      config: { timeoutMs: 1000 },
      tools: {},
      baseline: [],
      writes: [],
      logs: "",
      sandbox: async () => ({ exit: 0, output: "ok", denials: 0 }),
    }),
    repo + "-verify",
  );
  try {
    const result = await service.execute(r.msg, r.read().place, "repo", new AbortController().signal);
    expect(result.report.outcome).toBe("pass");
    const paths = (kind: string) =>
      result.checklist.flags
        .filter((f) => f.kind === kind)
        .map((f) => f.path)
        .toSorted();
    expect(paths("check_definition_changed")).toEqual([
      "new.ts",
      "old.ts",
      "shared.ts",
      "sub/bunfig.toml",
      "sub/local.ts",
      "tools/run checks.ts",
    ]);
    expect(paths("new_test_files")).toEqual(["sub/early.test.ts"]);
  } finally {
    r.store.close();
  }
}, 30000);

test.each([0, 1])(
  "oversized patch preserves exit %i, path flags and independent evidence",
  async (exit) => {
    const { repo, baseSha } = await repository();
    await Bun.write(repo + "/a-large", "x".repeat(2 ** 20));
    await Bun.write(repo + "/jsconfig.json", "{}");
    await git(repo, ["add", "a-large", "jsconfig.json"]);
    await git(repo, ["commit", "-m", "test: oversized patch"]);
    const candidate = {
      ...(await digest(repo)),
      headSha: baseSha,
      targetSha: baseSha,
      candidateSha: (await git(repo, ["rev-parse", "HEAD"])).toString().trim(),
    };
    const r = await rig({}, undefined, candidate, repo);
    const commands: string[] = [];
    const service = verificationService(
      r.store,
      r.redactor,
      () => ({
        control: r.control,
        config: { timeoutMs: 1000 },
        tools: {},
        baseline: [],
        writes: [],
        logs: "",
        sandbox: async (input) => {
          commands.push(input.argv.join(" "));
          return { exit, output: "checked", denials: 0 };
        },
      }),
      repo + "-verify",
    );
    try {
      const sealed = await service.execute(r.msg, r.read().place, "repo", new AbortController().signal);
      expect(commands).toEqual(["/bin/sh -c openspec validate example --strict"]);
      expect(sealed.report).toMatchObject({ outcome: exit ? "code_fail" : "pass", incomplete: false });
      const evidence: unknown = JSON.parse(evidenceFiles(r.control, r.redactor).read(sealed.ref, candidate));
      expect(evidence).toMatchObject({ checklist: { unavailableFlags: ["tests_weakened", "secret_in_diff"] } });
      expect(sealed.checklist.flags.map((flag) => flag.kind)).toEqual([
        "unchecked_tasks",
        "check_definition_changed",
        "diff_unavailable",
      ]);
      expect(
        (
          await r.store.commit(
            r.command("verification.result", "module:verification"),
            publish(r.msg, sealed, r.redactor),
          )
        ).ok,
      ).toBe(true);
      expect(r.read().a.state).toBe(exit ? "running" : "awaiting_review");
    } finally {
      r.store.close();
    }
  },
  30000,
);

test("a stopped check recovers on a fresh checkout of the bound candidate exactly once", async () => {
  const { repo, baseSha } = await repository();
  const candidate = { ...(await digest(repo)), candidateSha: baseSha, targetSha: baseSha };
  const r = await rig({}, undefined, candidate, repo);
  const results = () => count(r.path, "receipts", "name = 'verification.result'");
  const dirs: string[] = [];
  const heads: string[] = [];
  const service = (store: Store) =>
    verificationService(
      store,
      r.redactor,
      () => ({
        control: r.control,
        config: { timeoutMs: 1000 },
        tools: {},
        baseline: [],
        writes: [],
        logs: "",
        hooks: {
          ...noHooks,
          checkStarted() {
            if (store === r.store) {
              store.close();
              // Stop the in-memory retry loop too. No cancellation command goes to the store.
              void original.handle("verification.cancel", r.msg, "shutdown");
              throw new InjectedCrash();
            }
          },
        },
        sandbox: async (input) => {
          dirs.push(input.dir);
          heads.push(readFileSync(input.gitAccess!.metadata + "/HEAD", "utf8").trim());
          input.onStart?.(1);
          return { exit: 0, output: "", denials: 0 };
        },
      }),
      repo + "-verify",
    );
  const original = service(r.store);
  await original.handle("verification.requested", r.msg, "first");
  await original.idle();
  expect(results()).toBe(0);
  const restored = Store.open({ path: r.path, registry: r.registry, ports: r.ports });
  try {
    const resumed = service(restored);
    await resumed.recover();
    await resumed.idle();
    expect(heads).toEqual([baseSha, baseSha]);
    expect(new Set(dirs).size).toBe(2);
    expect(results()).toBe(1);
    expect(restored.snapshot(["verification"]).records.map((row) => row.fields["candidate"])).toEqual([candidate]);
    expect(restored.snapshot(["tasks"]).rows[0]?.fields["evidence"]).toMatchObject({ candidate, outcome: "pass" });
  } finally {
    restored.close();
  }
}, 30000);
