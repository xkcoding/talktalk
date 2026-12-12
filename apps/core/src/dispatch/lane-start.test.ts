import { test, expect } from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";

import { template, tid, scope } from "../authz/testing/builders.ts";
import { startTestCore, nextEvent } from "../lanes/testing/core.ts";
import { entitlementFixture } from "../secrets/entitlement-fixture.ts";
import { safeEnvName } from "../secrets/entitlement.ts";
import { Redactor } from "../secrets/redaction.ts";
import { OutboxWorker } from "../store/worker.ts";
import { fixture } from "./fixture.ts";
import { socketRoot, hostSettings, exactHits } from "./lane-fixture.ts";
import { LaneStarts, registerHost } from "./lane-start.ts";
import { decodeTask, update } from "./rows.ts";
import { repository } from "./testing.ts";
import { registerFence, registerWorktree } from "./worktree.ts";

test("INV-DISPATCH-011 npm configuration variables remain forbidden", () => {
  for (const name of ["NPM_CONFIG_USERCONFIG", "NPM_TOKEN_EXTRA", "npm_config_proxy"])
    expect(safeEnvName(name)).toBe(false);
  expect(safeEnvName("NPM_TOKEN")).toBe(true);
});
test.each([true, false])(
  "INV-DISPATCH-011 in-memory handoff and persistence scan, readable=%j",
  async (readable) => {
    const credentialId = tid("cred", 1);
    const policy = template({
      scope: scope({ secrets: [{ credentialId, envName: readable ? "NPM_TOKEN" : "SERVICE_KEY" }] }),
    });
    const { store, registry, start, path } = await fixture(
      {},
      (r) => {
        registerFence(r);
        registerWorktree(r);
      },
      policy,
    );
    const { backend, keychain } = entitlementFixture();
    const root = socketRoot();
    const core = await startTestCore({ root });
    const { repo, baseSha } = repository();
    const redactor = new Redactor();
    const value = "opaque-synthetic-credential-0";
    const script =
      'console.log(JSON.stringify({keys:Object.keys(process.env).filter(k=>k.endsWith("_TOKEN")),digest:new Bun.CryptoHasher("sha256").update(process.env.NPM_TOKEN??"").digest("hex"),echo:process.env.NPM_TOKEN}));for await(const _ of Bun.stdin.stream()){}';
    const starts = new LaneStarts({
      store,
      endpoint: core.endpoint,
      redactor,
      keychain,
      settings: hostSettings(root, [process.execPath, "-e", script]),
      notify: () => {},
    });
    registerHost(registry, starts, (t, connEpoch) => update(t, t.a, "fixture", { connEpoch }));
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
        return;
      }
      expect(task.row.fields["connEpoch"]).toBe(1);
      const event = await seen;
      if (event.kind !== "applied" || event.record.dir !== "in") throw new Error("missing evidence");
      const report = JSON.parse(event.record.line);
      expect(report.keys).toEqual(["NPM_TOKEN"]);
      expect(report.digest).toBe(new Bun.CryptoHasher("sha256").update(value).digest("hex"));
      expect(report.echo === value).toBe(false);
      expect(redactor.text(value) === value).toBe(false);
      const closed = nextEvent(core.endpoint, (e) => e.kind === "closed");
      core.endpoint.send(task.a.laneId, { type: "lane.stop", reason: "task_ended" });
      await closed;
      starts.release(task.a.laneId);
      expect(redactor.text(value) === value).toBe(true);
      expect(JSON.stringify(store.outbox.rows()).includes(value)).toBe(false);
      for (const dir of [root, dirname(path), task.place.worktreePath]) expect(exactHits(dir, value)).toBe(0);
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
  },
  30000,
);
