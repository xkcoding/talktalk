import { expect, test, spyOn } from "bun:test";
import {
  appendFileSync,
  existsSync,
  utimesSync,
  statSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  lstatSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";

import { git } from "../dispatch/git.ts";
import { repository } from "../dispatch/testing.ts";
import { discover } from "./discover.ts";
import { readGit } from "./git.ts";

function hashes(repo: string) {
  const files = new Bun.Glob("**/*").scanSync({ cwd: repo, dot: true, onlyFiles: false });
  const entries = new Map<string, string>();
  for (const file of files) {
    const path = join(repo, file),
      stat = lstatSync(path);
    if (stat.isDirectory()) continue;
    entries.set(
      file,
      stat.isSymbolicLink()
        ? readlinkSync(path)
        : new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex"),
    );
  }
  return entries;
}
test("committed directories only, without following links or changing repo bytes", async () => {
  const { repo, path } = await repository();
  const dir = dirname(path);
  renameSync(path, join(dir, "fix-typo"));
  for (const name of ["add-greeting", "archive/older", "Bad_Name"]) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "tasks.md"), "");
  }
  for (const file of ["README.md", "valid-name"]) writeFileSync(join(dir, file), "");
  symlinkSync(dirname(repo), join(dir, "linked"));
  await git(repo, ["add", "--", "openspec"]);
  await git(repo, ["commit", "-m", "test: changes"]);
  const commitSha = (await git(repo, ["rev-parse", "HEAD"])).toString().trim();
  mkdirSync(join(dir, "draft-x"));
  writeFileSync(join(dir, "draft-x/tasks.md"), "draft");
  const before = hashes(repo);
  for (const name of [".git/index", ".git/config", ".git/refs/heads/main", "openspec/changes/draft-x/tasks.md"])
    expect(before.has(name)).toBe(true);
  expect(await discover(repo)).toEqual({ commitSha, ids: ["add-greeting", "fix-typo"], truncated: false });
  expect(hashes(repo)).toEqual(before);
}, 30000);

// Build a wide committed tree without writing thousands of working files.
test.each([256, 300, 16000])(
  "bound the committed list and git output for %i trees",
  async (count) => {
    const { repo } = await repository();
    const object = async (args: string[], input?: string) =>
      (await git(repo, args, undefined, input ? Buffer.from(input) : undefined)).toString().trim();
    const tree = (entries: string) => object(["mktree"], entries);
    const example = await object(["rev-parse", "HEAD:openspec/changes/example"]);
    const ids = Array.from({ length: count }, (_, i) => "change-" + i);
    const changes = await tree(ids.map((id) => "040000 tree " + example + "\t" + id + "\n").join(""));
    const spec = await tree("040000 tree " + changes + "\tchanges\n");
    const root = await tree("040000 tree " + spec + "\topenspec\n");
    const commitSha = await object(["commit-tree", root, "-p", "HEAD", "-m", "test: wide"]);
    await git(repo, ["update-ref", "HEAD", commitSha]);
    expect(await discover(repo)).toEqual({ ids: ids.toSorted().slice(0, 256), truncated: count > 256, commitSha });
  },
  30000,
);

test("unknown on alternates, a missing repository or a replaced root", async () => {
  const { repo } = await repository();
  const other = await repository();
  writeFileSync(join(repo, ".git/objects/info/alternates"), other.repo + "/.git/objects\n");
  expect(await discover(repo)).toBeNull();
  renameSync(repo, repo + "-gone");
  expect(await discover(repo)).toBeNull();
  symlinkSync(other.repo, repo);
  expect(await discover(repo)).toBeNull();
}, 30000);

test("hanging git is terminated with its helper and produces no changes", async () => {
  const { repo } = await repository();
  expect(Bun.spawnSync(["mkfifo", join(repo, "pipe")]).exitCode).toBe(0);
  const probe = replaceFirstProcess(() => [
    "/bin/sh",
    "-c",
    '/bin/cat <"$1/pipe" & echo $! >"$1/child.pid"; wait',
    "hung",
    repo,
  ]);
  try {
    const result = await discover(repo);
    expect(probe).toHaveBeenCalled();
    expect(result).toBeNull();
    const pid = readFileSync(join(repo, "child.pid"), "utf8").trim();
    expect(pid).toMatch(/^\d+$/);
    const state = Bun.spawnSync(["/bin/ps", "-o", "state=", "-p", pid]).stdout.toString().trim();
    expect(state === "" || state.startsWith("Z")).toBe(true);
  } finally {
    probe[Symbol.dispose]();
  }
}, 12000);
test("reject a Git config redirected outside the repository", async () => {
  const { repo } = await repository();
  const file = join(repo, ".git/config"),
    outside = repo + "-config";
  renameSync(file, outside);
  symlinkSync(outside, file);
  expect(await discover(repo)).toBeNull();
}, 15000);
test("ignore include.path without reading the outside file", async () => {
  const { repo, baseSha } = await repository();
  const outside = repo + "-include";
  writeFileSync(outside, "[malformed\n");
  utimesSync(outside, 1, 1);
  const before = statSync(outside).atimeMs;
  appendFileSync(join(repo, ".git/config"), `\n[include]\n path = "${outside}"\n`);
  const changes = await discover(repo);
  expect(statSync(outside).atimeMs).toBe(before);
  expect(changes?.commitSha).toBe(baseSha);
}, 15000);

test("a missing promisor tree cannot run repository sshCommand", async () => {
  const { repo } = await repository();
  const sha = (await git(repo, ["rev-parse", "HEAD:openspec/changes"])).toString().trim();
  const tree = join(repo, ".git/objects", sha.slice(0, 2), sha.slice(2));
  renameSync(tree, tree + "-missing");
  const marker = join(repo, "invoked");
  writeFileSync(join(repo, "local-probe"), "#!/bin/sh\n: > '" + marker + "'\nexit 1\n", { mode: 0o755 });
  appendFileSync(
    join(repo, ".git/config"),
    `
[core]
 repositoryformatversion = 1
 sshCommand = "'${repo}/local-probe'"
[extensions]
 partialClone = origin
[remote "origin"]
 url = ssh://invalid.invalid/fixture
 promisor = true
 partialclonefilter = tree:0
`,
  );
  const changes = await discover(repo);
  expect(existsSync(marker)).toBe(false);
  expect(changes).toBeNull();
}, 15000);

test("an inherited PATH cannot select the discovery executable", async () => {
  const { repo, baseSha } = await repository();
  writeFileSync(join(repo, "git"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const previous = process.env["PATH"];
  try {
    process.env["PATH"] = repo;
    expect((await discover(repo))?.commitSha).toBe(baseSha);
  } finally {
    process.env["PATH"] = previous;
  }
}, 15000);
test("resolve packed HEAD and detached HEAD without trusting paths in refs", async () => {
  const { repo, baseSha } = await repository();
  await git(repo, ["pack-refs", "--all"]);
  expect((await discover(repo))?.commitSha).toBe(baseSha);
  const head = join(repo, ".git/HEAD");
  writeFileSync(head, baseSha + "\n");
  expect((await discover(repo))?.commitSha).toBe(baseSha);
  writeFileSync(head, "ref: refs/heads/../../config\n");
  expect(await discover(repo)).toBeNull();
}, 15000);
function replaceFirstProcess(replace: (command: string[]) => string[]) {
  const processes: {
    spawn(
      cmd: string[],
      options: { stdin: "ignore"; stdout: "pipe"; stderr: "ignore" },
    ): Bun.Subprocess<"ignore", "pipe", "ignore">;
  } = Bun;
  const original = processes.spawn.bind(processes);
  return spyOn(processes, "spawn").mockImplementationOnce((cmd, options) => original(replace(cmd), options));
}
test.each(["stderr", "stdout"])(
  "rev-parse limit when extra bytes go to %s",
  async (stream) => {
    const { repo, baseSha } = await repository();
    const probe = replaceFirstProcess((cmd) => [
      "/bin/sh",
      "-c",
      `printf '%200s' '' ${stream === "stderr" ? ">&2" : ""}; exec "$@"`,
      "warning",
      ...cmd,
    ]);
    try {
      const result = await discover(repo);
      expect(probe).toHaveBeenCalled();
      if (stream === "stderr") expect(result?.commitSha).toBe(baseSha);
      else expect(result).toBeNull();
    } finally {
      probe[Symbol.dispose]();
    }
  },
  15000,
);
test("reject incomplete tree output even when Git exits successfully", async () => {
  const { repo } = await repository();
  let injected = false;
  const result = await discover(repo, undefined, (root, args, ...rest) => {
    if (args[0] !== "ls-tree") return readGit(root, args, ...rest);
    const probe = replaceFirstProcess(() => [
      "/usr/bin/printf",
      "040000 tree " + "a".repeat(40) + "\topenspec/changes/partial",
    ]);
    try {
      const tree = readGit(root, args, ...rest);
      injected = probe.mock.calls.length > 0;
      return tree;
    } finally {
      probe[Symbol.dispose]();
    }
  });
  expect(injected).toBe(true);
  expect(result).toBeNull();
}, 15000);
test("a tree read over its byte budget cannot publish partial ids", async () => {
  const { repo } = await repository();
  const result = await discover(repo, undefined, (root, args, limit, consume) =>
    readGit(root, args, args[0] === "ls-tree" ? 32 : limit, consume),
  );
  expect(result).toBeNull();
}, 15000);
