import { expect } from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";

import { template, tid, scope } from "../authz/testing/builders.ts";
import { startTestCore, nextEvent } from "../lanes/testing/core.ts";
import { entitlementFixture } from "../secrets/entitlement-fixture.ts";
import { resolveLaneSecrets } from "../secrets/entitlement.ts";
import { Redactor } from "../secrets/redaction.ts";
import { SecretSafeSinks } from "../secrets/sinks.ts";
import { OutboxWorker } from "../store/worker.ts";
import { move } from "./domain/task-machine.ts";
import { fixture } from "./fixture.ts";
import { socketRoot, hostSettings, exactHits } from "./lane-fixture.ts";
import { LaneStarts, registerHost } from "./lane-start.ts";
import { current, decodeTask, update } from "./rows.ts";
import { repository } from "./testing.ts";
import { sampleCandidate } from "./verification-fixture.ts";
import { handoff, registerVerification, verificationResult } from "./verification-port.ts";
import { registerFence, registerWorktree } from "./worktree.ts";

export async function injectionScan(readable: boolean, observed = new Set<string>()) {
  const credentialId = tid("cred", 1);
  const policy = template({
    scope: scope({ secrets: [{ credentialId, envName: readable ? "NPM_TOKEN" : "SERVICE_KEY" }] }),
  });
  const { store, registry, start, path, command } = await fixture(
    {},
    (r) => {
      registerFence(r);
      registerWorktree(r);
    },
    policy,
  );
  const { backend, keychain, request, entitlement } = entitlementFixture();
  const root = socketRoot();
  const core = await startTestCore({ root });
  const { repo, baseSha } = await repository();
  const redactor = new Redactor();
  const value = "opaque-synthetic-credential-0";
  // entitlementFixture seeds the second Keychain ref, never listed in the mandate.
  const gh = "opaque-synthetic-credential-1";
  const secrets = [value, gh];
  const ghDigest = new Bun.CryptoHasher("sha256").update(gh).digest("hex");
  const sinks: unknown[] = [];
  const log = new SecretSafeSinks(redactor, (record) => sinks.push(record));
  const script =
    'console.log(JSON.stringify({digests:Object.values(process.env).map(v=>new Bun.CryptoHasher("sha256").update(v).digest("hex")),keys:Object.keys(process.env).filter(k=>k.endsWith("_TOKEN")),digest:new Bun.CryptoHasher("sha256").update(process.env.NPM_TOKEN??"").digest("hex"),echo:process.env.NPM_TOKEN}));for await(const _ of Bun.stdin.stream()){}';
  const starts = new LaneStarts({
    store,
    endpoint: core.endpoint,
    redactor,
    keychain,
    settings: hostSettings(root, [process.execPath, "-e", script]),
    notify: () => {},
  });
  registerHost(registry, starts, (t, connEpoch) => update(t, t.a, "fixture", { connEpoch }));
  registerVerification(registry, async (_type, message) => {
    expect(resolveLaneSecrets({ ...request, purpose: "verification" }, keychain, () => entitlement).ok).toBe(false);
    // C12 is pending. Exercise the C11 verifier port with an isolated child.
    const child = Bun.spawnSync([process.execPath, "-e", "console.log(JSON.stringify(process.env))"], {
      env: { PATH: "/usr/bin:/bin", TT_CANDIDATE: message.candidate.candidateSha },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(child.exitCode).toBe(0);
    const env = child.stdout.toString();
    expect(env.includes(message.candidate.candidateSha)).toBe(true);
    sinks.push(message, env);
    observed.add("verification env");
  });
  const worker = new OutboxWorker(store, { id: "start" });
  if (!readable) backend.failNext("keychain_denied");
  try {
    const seen = nextEvent(core.endpoint, (e) => e.kind === "applied" && e.record.dir === "in");
    expect((await start(repo, baseSha)).ok).toBe(true);
    worker.start();
    await worker.idle();
    expect(worker.failures).toEqual([]);
    const task = decodeTask(store.snapshot(["tasks"]).rows[0]);
    if (!task) throw new Error("missing task");
    expect(backend.calls.map((c) => c.ref.credentialId)).toEqual([credentialId]);
    if (!readable) {
      expect(task.row).toMatchObject({ state: "failed", reason: "agent_start", fields: { failure: credentialId } });
      expect(store.snapshot(["credentials"]).rows[0]?.state).toBe("invalid");
      expect(core.endpoint.connected(task.a.laneId)).toBe(false);
      return secrets.reduce((sum, v) => sum + exactHits(root, v) + exactHits(dirname(path), v), 0);
    }
    expect(task.row.fields["connEpoch"]).toBe(1);
    const event = await seen;
    if (event.kind !== "applied" || event.record.dir !== "in") throw new Error("missing evidence");
    const report = JSON.parse(event.record.line);
    expect(report.digests).not.toContain(ghDigest);
    observed.add("gh absent");
    expect(report.keys).toEqual(["NPM_TOKEN"]);
    expect(report.digest).toBe(new Bun.CryptoHasher("sha256").update(value).digest("hex"));
    expect(report.echo === value).toBe(false);
    expect(redactor.text(value) === value).toBe(false);
    expect(log.text("log", "agent output " + value).ok).toBe(true);
    expect(sinks.length).toBeGreaterThan(0);
    observed.add("core log");
    const { taskId, attemptId } = task.a;
    for (const stage of ["running", "verify"]) {
      const result = await store.commit(command(stage), (ctx) => {
        const t = current(ctx, taskId);
        if (!t) throw new Error("Missing task");
        return {
          result: {},
          ...(stage === "running"
            ? update(t, move(t.a, "running"), "fixture", { turnComplete: true })
            : handoff(t, sampleCandidate)),
        };
      });
      expect(result.ok).toBe(true);
    }
    await worker.idle();
    expect(observed.has("verification env")).toBe(true);
    const reportResult = await store.commit(
      command("verification.result", "module:verification"),
      verificationResult(
        taskId,
        attemptId,
        { candidate: sampleCandidate, outcome: "pass", evidenceRef: tid("evidence", 1) },
        redactor,
      ),
    );
    expect(reportResult.ok).toBe(true);
    const evidence = store.snapshot(["tasks"]).rows[0]?.fields["evidence"];
    expect(evidence).toMatchObject({ outcome: "pass" });
    sinks.push(evidence, store.auditTrail("task", taskId), store.outbox.rows());
    observed.add("evidence");
    expect(backend.calls.map((c) => c.ref.credentialId)).toEqual([credentialId]);
    const closed = nextEvent(core.endpoint, (e) => e.kind === "closed");
    core.endpoint.send(task.a.laneId, { type: "lane.stop", reason: "task_ended" });
    await closed;
    starts.release(task.a.laneId);
    expect(redactor.text(value) === value).toBe(true);
    expect(JSON.stringify(store.outbox.rows()).includes(value)).toBe(false);
    return secrets.reduce(
      (total, secret) =>
        total +
        Number(JSON.stringify(sinks).includes(secret)) +
        [root, dirname(path), task.place.worktreePath].reduce((sum, dir) => sum + exactHits(dir, secret), 0),
      0,
    );
  } finally {
    worker.stop();
    for (const id of starts.masks.keys()) core.endpoint.send(id, { type: "lane.stop", reason: "task_ended" });
    core.stop();
    store.close();
    backend.dispose();
    await Bun.file(core.socket)
      .delete()
      .catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
}
