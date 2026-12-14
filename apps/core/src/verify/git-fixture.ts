import { tid } from "../authz/testing/builders.ts";
import { naming } from "../dispatch/dispatch-txn.ts";
import { git, run } from "../dispatch/git.ts";
import { repository } from "../dispatch/testing.ts";
import { createTree } from "../dispatch/worktree.ts";
export async function gitFixture() {
  const { repo, baseSha } = await repository();
  const remote = repo + ".git";
  if (!(await run(repo, ["git", "clone", "--bare", repo, remote])).ok) throw Error("Local fixture failed");
  await git(repo, ["remote", "add", "origin", remote]);
  const lane = {
    ...naming(repo, "example", 1),
    repo,
    baseSha,
    changeId: "example",
    targetBranch: "main",
    instanceId: tid("agent", 1),
  };
  if ((await createTree(lane)).kind !== "completed") throw Error("Fixture lane failed");
  return { repo, remote, lane, baseSha };
}
