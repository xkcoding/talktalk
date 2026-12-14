import { basename, join } from "node:path";

import { fields } from "@talktalk/protocol";

import { checkedIndex, pinned, primary, verifyRemoval } from "../dispatch/git-identity.ts";
import { run } from "../dispatch/git.ts";
import type { Location } from "../dispatch/rows.ts";

const fixed = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "core.splitIndex=false",
  "core.pager=cat",
  "core.editor=false",
  "core.askPass=false",
  "core.sshCommand=ssh",
  "credential.helper=",
  "commit.gpgSign=false",
  "tag.gpgSign=false",
  "push.gpgSign=false",
  "push.followTags=false",
  "push.recurseSubmodules=no",
  "submodule.recurse=false",
  "fetch.prune=false",
  "remote.origin.mirror=false",
  "maintenance.auto=false",
  "gc.auto=0",
  "diff.external=",
  "merge.autoStash=false",
  "rerere.enabled=false",
  "core.attributesFile=/dev/null",
  "core.untrackedCache=false",
  "core.sparseCheckout=false",
  "core.multiPackIndex=false",
  "core.commitGraph=false",
];
const options = (keys: string[]) => keys.flatMap((k) => ["-c", k]);
function sha(value: string) {
  if (!fields.sha.decode(value).ok) throw Error("Expected commit hash");
  return value;
}
export function laneRef(lane: Location) {
  if (
    !fields.changeId.decode(lane.changeId).ok ||
    !new RegExp("^change/" + lane.changeId + "(?:-g[1-9][0-9]*)?$").test(lane.branch)
  )
    throw Error("Invalid lane ref");
  return "refs/heads/" + lane.branch;
}
export function safeGit(lane: Location) {
  const ref = laneRef(lane);
  if (
    !/^[a-zA-Z0-9_][a-zA-Z0-9._/-]*$/.test(lane.targetBranch) ||
    lane.targetBranch.includes("..") ||
    lane.targetBranch === lane.branch
  )
    throw Error("Invalid target");
  const target = "refs/heads/" + lane.targetBranch;
  function identity(where: string) {
    if (where === "lane") return pinned(lane);
    const root = pinned(primary(lane));
    if (where === "repo") return root;
    verifyRemoval(root.GIT_COMMON_DIR, where);
    return { ...root, GIT_WORK_TREE: where, GIT_DIR: join(root.GIT_COMMON_DIR, "worktrees", basename(where)) };
  }
  async function invoke(args: string[], where = "lane") {
    const base = identity(where);
    const env = {
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_ALLOW_PROTOCOL: "https:ssh:file",
      GIT_EDITOR: "false",
      GIT_PAGER: "cat",
      GIT_LITERAL_PATHSPECS: "1",
      GIT_ATTR_NOSYSTEM: "1",
    };
    const cmd = ["git", "--no-pager", ...options(fixed)];
    const config = await run(base.GIT_WORK_TREE, [...cmd, "config", "--includes", "--name-only", "-z", "--list"], {
      ...env,
      ...base,
    });
    if (!config.ok) throw Error("Cannot read Git configuration");
    const clear: string[] = [];
    for (const key of config.bytes.toString().split("\0")) {
      if (/^filter\..+\.(clean|smudge|process|required)$/.test(key))
        clear.push(key + (key.endsWith(".required") ? "=false" : "="));
      if (
        /^(?:merge\..+\.driver|remote\.origin\.(?:pushurl|receivepack|uploadpack|vcs)|url\..+\.(?:push)?insteadof|extensions\.worktreeconfig|core\.alternaterefscommand|core\.gitproxy|credential\..+\.helper|http\..*extraheader|gpg\..*program)$/.test(
          key,
        )
      )
        throw Error("External Git configuration refused");
    }
    const paths = identity(where);
    const index = checkedIndex(paths.GIT_DIR);
    return run(
      paths.GIT_WORK_TREE,
      [...cmd, ...options(clear), ...args],
      // worktree remove runs a nested status in the lane, with its own index.
      args[0] === "worktree" ? { ...env, ...paths } : { ...env, ...paths, GIT_INDEX_FILE: index },
      undefined,
      120000,
    );
  }
  async function text(args: string[], where = "lane") {
    const result = await invoke(args, where);
    if (!result.ok) throw Error("Git failed: " + args[0]);
    return result.bytes.toString();
  }
  async function origin() {
    const url = (await text(["config", "--get-all", "remote.origin.url"], "repo")).trimEnd();
    if (!/^(?:https:\/\/|ssh:\/\/|git@|\/|file:\/\/\/)/.test(url) || /[\r\n\0]/.test(url))
      throw Error("Invalid origin");
    return url;
  }
  async function remote(branch: string) {
    const result = await text(["ls-remote", "--refs", await origin(), branch], "repo");
    if (!result) return undefined;
    const [id, name] = result.trimEnd().split("\t");
    if (name !== branch || !id) throw Error("Unexpected remote ref");
    return sha(id);
  }
  const rev = async (spec: string, where = "lane") => sha((await text(["rev-parse", "--verify", spec], where)).trim());
  return {
    head: () => rev("HEAD"),
    branchTip: () => rev(ref, "repo"),
    list: (id: string) => text(["ls-tree", "-rz", sha(id), "--", "openspec"]),
    blob: (id: string) => text(["cat-file", "blob", sha(id)]),
    status: () => text(["status", "--no-renames", "--porcelain=v1", "-z", "--untracked-files=all"]),
    tree: (id: string) => rev(sha(id) + "^{tree}"),
    parent: (id: string) => rev(sha(id) + "^"),
    paths: (id: string) => text(["diff-tree", "--no-renames", "--no-commit-id", "--name-only", "-z", "-r", sha(id)]),
    stage: async (paths: string[]) => {
      if (!paths.length || paths.some((p) => !p.startsWith("openspec/") || p.split("/").includes("..")))
        throw Error("Invalid archive paths");
      await text(["add", "--", ...paths]);
    },
    commit: async (message: string) => {
      await text(["commit", "--no-gpg-sign", "-m", message]);
      return rev("HEAD");
    },
    commitTree: async (tree: string, parents: string[], message: string) =>
      sha((await text(["commit-tree", sha(tree), ...parents.flatMap((p) => ["-p", sha(p)]), "-m", message])).trim()),
    advance: async (from: string, to: string, checkout = false) => {
      if (!(await invoke(["merge-base", "--is-ancestor", sha(from), sha(to)])).ok) throw Error("Non-fast-forward");
      await text(["update-ref", ref, to, from]);
      await text(checkout ? ["read-tree", "-m", "-u", from, to] : ["read-tree", to]);
    },
    merge: async (dir: string, a: string, b: string) => invoke(["merge-tree", "--write-tree", sha(a), sha(b)], dir),
    reachable: async (a: string, b: string) =>
      (await invoke(["merge-base", "--is-ancestor", sha(a), sha(b)], "repo")).ok,
    remoteTip: () => remote(ref),
    remoteTarget: () => remote(target),
    origin,
    fetch: async (branch: "target" | "lane") => {
      await text([
        "fetch",
        "--no-recurse-submodules",
        "--no-tags",
        "--refmap=",
        await origin(),
        branch === "target" ? target : ref,
      ]);
      return rev("FETCH_HEAD");
    },
    push: async (tip: string, branch = lane.branch) => {
      if (branch !== lane.branch || (await rev(ref)) !== sha(tip)) throw Error("Invalid push");
      await text(["push", "--no-follow-tags", "--recurse-submodules=no", await origin(), tip + ":" + ref]);
    },
    branchExists: async () =>
      (await text(["for-each-ref", "--format=%(refname)", ref], "repo")).split("\n").includes(ref),
    removeMerged: async (tip: string, proof: { state: string; head: string; merge: string | null }) => {
      if (
        proof.state !== "merged" ||
        !proof.merge ||
        sha(tip) !== proof.head ||
        (await rev(ref, "repo")) !== tip ||
        (await rev("HEAD")) !== tip ||
        (await text(["symbolic-ref", "HEAD"])).trim() !== ref ||
        (await text(["status", "--porcelain=v1", "--untracked-files=all"]))
      )
        throw Error("Unconfirmed cleanup");
      verifyRemoval(lane.gitCommonDir, lane.worktreePath);
      await text(["worktree", "remove", "--", lane.worktreePath], "repo");
      if ((await rev(ref, "repo")) !== tip) throw Error("Unconfirmed local branch");
      if (!(await invoke(["branch", "-d", "--", lane.branch], "repo")).ok)
        await text(["update-ref", "-d", ref, tip], "repo");
    },
  };
}
