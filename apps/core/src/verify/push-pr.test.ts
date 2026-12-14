import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { run, git } from "../dispatch/git.ts";
import { Redactor } from "../secrets/redaction.ts";
import { SecretValue } from "../secrets/secret-value.ts";
import { fakeGh } from "./fake-gh.ts";
import { gitFixture } from "./git-fixture.ts";
import { push, probePush, pullRequest, probePr } from "./push-pr.ts";

test("INV-FINAL-004 probe after push crash and lost PR reply, require one redacted PR", async () => {
  const { lane, baseSha } = await gitFixture();
  const fake = fakeGh(baseSha);
  const redactor = new Redactor();
  redactor.register(SecretValue.fromText("fixture-secret"));
  const info = {
    tip: baseSha,
    candidateSha: "a".repeat(40),
    targetSha: baseSha,
    digest: "digest-1",
    agent: "codex",
    model: "model-1",
    summary: "3/12 fixture-secret",
  };
  expect(await push(lane, info)).toBe("confirmed");
  expect(await probePush(lane, info.tip)).toBe(true);
  const gh = async (args: string[]) => {
    const result = await fake.gh(args);
    if (args[1] === "create") throw Error("lost response");
    return result;
  };
  expect(await pullRequest(lane, info, gh, redactor)).toBe(7);
  expect(await pullRequest(lane, info, gh, redactor)).toBe(7);
  const creates = fake.calls.filter((c) => c[1] === "create");
  expect(creates).toHaveLength(1);
  const body = creates[0]?.at(-1);
  for (const word of ["example", "digest-1", info.candidateSha, baseSha, "3/12", "codex", "model-1"])
    expect(body).toContain(word);
  expect(body).not.toContain("fixture-secret");
  fake.items.push(fake.pr);
  expect(await probePr(lane, info, gh)).toBeUndefined();
}, 30000);
test("INV-FINAL-004 diverged remote is never overwritten", async () => {
  const { lane, repo, baseSha, remote } = await gitFixture();
  writeFileSync(join(repo, "new"), "remote");
  await git(repo, ["add", "--", "new"]);
  await git(repo, ["commit", "-m", "test: remote advance"]);
  const other = (await git(repo, ["rev-parse", "HEAD"])).toString().trim();
  expect((await run(remote, ["git", "fetch", repo, "refs/heads/main:refs/heads/" + lane.branch])).ok).toBe(true);
  expect(
    await push(lane, {
      tip: baseSha,
      candidateSha: baseSha,
      targetSha: baseSha,
      digest: "digest",
      agent: "codex",
      model: "model",
      summary: "verified",
    }),
  ).toBe("remote_diverged");
  expect(await probePush(lane, other)).toBe(true);
}, 30000);
