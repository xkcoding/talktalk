import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

import { tid, AT, template, scope } from "../authz/testing/builders.ts";
import { Redactor } from "../secrets/redaction.ts";
import type { Snapshot, StateRow } from "../store/types.ts";
import { validateBase, checkSnapshot } from "./gate.ts";
import { git } from "./git.ts";
import { repository } from "./testing.ts";
const req = { changeId: "example", repoId: tid("repo", 1), instanceId: tid("agent", 1) };
// Two real Git repositories and two OpenSpec CLI launches share this integration test's deadline.
test("INV-DISPATCH-013 validate the immutable base, allow manual tasks, refuse edits without creating a lane", async () => {
  const { repo, path, baseSha } = await repository();
  const check = async () => await validateBase(repo, "example", "main", new Redactor());
  expect(await check()).toMatchObject({ base: { baseSha, targetBranch: "main" } });
  appendFileSync(join(path, "tasks.md"), "changed");
  expect(await check()).toMatchObject({ reject: { details: { reason: "change_uncommitted" } } });
  expect((await git(repo, ["worktree", "list", "--porcelain"])).toString().match(/^worktree /gm)).toHaveLength(1);
  const invalid = await validateBase((await repository(false)).repo, "example", "main", new Redactor());
  expect(invalid).toMatchObject({
    reject: { details: { reason: "change_invalid", output: expect.stringContaining("example") } },
  });
}, 30_000);
test("INV-DISPATCH-013 duplicate, unavailable and untested instances, missing template", () => {
  const snapshot: Snapshot = { seq: 1, asOf: AT, records: [], rows: [], unattended: [] };
  const row: StateRow = {
    entity: "agent",
    id: req.instanceId,
    state: "ready",
    fields: {},
    since: AT,
    asOf: AT,
    version: 1,
  };
  const check = (...rows: StateRow[]) => checkSnapshot({ ...snapshot, rows }, req);
  for (const state of ["not_installed", "not_logged_in", "untested"])
    expect(check({ ...row, state })).toMatchObject({ reject: { details: { state, reason: "instance_not_ready" } } });
  expect(check({ ...row, state: "untested", fields: { detectedVersion: "1", optedInVersion: "1" } })).toMatchObject({
    reject: { details: { reason: "template_missing" } },
  });
  expect(check({ ...row, entity: "task", state: "running", fields: req, id: "task_existing" })).toMatchObject({
    reject: { details: { taskId: "task_existing", reason: "active_lane_exists" } },
  });
});
test("INV-DISPATCH-013 a confirmed credential must still be valid", () => {
  const credentialId = tid("cred", 1);
  const { id, version, ...rest } = template({ scope: scope({ secrets: [{ credentialId, envName: "NPM_TOKEN" }] }) });
  const record = {
    kind: "authz.template",
    id: req.repoId + ":change",
    version,
    asOf: AT,
    fields: {
      ...rest,
      templateId: id,
      credentialConfirmation: { confirmationId: "ok", tier: 3, credentialIds: [credentialId], at: AT },
    },
  };
  const agent: StateRow = {
    entity: "agent",
    id: req.instanceId,
    state: "ready",
    fields: {},
    since: AT,
    asOf: AT,
    version,
  };
  const check = (state: string) =>
    checkSnapshot(
      {
        seq: 1,
        asOf: AT,
        records: [record],
        rows: [agent, { ...agent, id: credentialId, state, entity: "credential" }],
        unattended: [],
      },
      req,
    );
  expect(check("valid")).toHaveProperty("template");
  expect(check("invalid")).toMatchObject({ reject: { details: { credentialId, reason: "credential_unavailable" } } });
});

test("configuration warning names the refused key and omits its value", async () => {
  const { repo } = await repository();
  await git(repo, ["config", "core.gitProxy", "https://x:tok-123@example.invalid"]);
  const result = await validateBase(repo, "example", "main", new Redactor());
  expect(result).toMatchObject({
    reject: { details: { reason: "change_invalid", output: expect.stringContaining("core.gitproxy") } },
  });
  expect(JSON.stringify(result)).not.toContain("tok-123");
});
