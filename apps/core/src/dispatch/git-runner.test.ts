import { expect, spyOn, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { tid } from "../authz/testing/builders.ts";
import { Redactor } from "../secrets/redaction.ts";
import { makeCandidate } from "./candidate.ts";
import { digest } from "./digest.ts";
import { naming } from "./dispatch-txn.ts";
import { validateBase } from "./gate.ts";
import { gitOperation, pinned } from "./git-identity.ts";
import { git, run, GitEnvRefused, GitUnavailable, requireLazyFetchSwitch } from "./git.ts";
import { repository } from "./testing.ts";
import { createTree } from "./worktree.ts";

function script(path: string, body = 'touch "$0.called"') {
  writeFileSync(path, "#!/bin/sh\n" + body + "\n", { mode: 0o700 });
  return path;
}

test("relative PATH cannot substitute git or another tool", async () => {
  const { repo, baseSha } = await repository();
  mkdirSync(join(repo, "bin"));
  const fake = script(join(repo, "bin/git"));
  const tool = script(join(repo, "bin/tt-fake-tool"));
  const original = process.env["PATH"];
  try {
    process.env["PATH"] = "bin:/usr/bin";
    const head = await git(repo, ["rev-parse", "HEAD"]);
    const version = await run(repo, ["git", "--version"]);
    const missing = await run(repo, ["tt-fake-tool"]).catch((error: unknown) => error);
    expect([fake, tool].map((file) => existsSync(file + ".called"))).toEqual([false, false]);
    expect(head.toString().trim()).toBe(baseSha);
    expect(version.output).toMatch(/^git version \d+\./);
    expect(missing).toMatchObject({ code: "ENOENT" });
  } finally {
    if (original === undefined) delete process.env["PATH"];
    else process.env["PATH"] = original;
  }
});

test("lazy fetch never invokes a planted ssh command", async () => {
  const { repo } = await repository();
  const tree = (await git(repo, ["rev-parse", "HEAD^{tree}"])).toString().trim();
  const ssh = script(join(repo, "ssh"), 'touch "$0.called"\nexit 1');
  appendFileSync(
    join(repo, ".git/config"),
    `
[core]
  repositoryFormatVersion = 1
  sshCommand = "'${ssh}'"
[extensions]
  partialClone = origin
[remote "origin"]
  promisor = true
  url = ssh://example.invalid/x
`,
  );
  unlinkSync(join(repo, ".git/objects", tree.slice(0, 2), tree.slice(2)));
  const args = ["ls-tree", "-r", "HEAD"];
  const errors = await Promise.allSettled([digest(repo), git(repo, args)]);
  const direct = await run(repo, ["git", ...args], pinned(repo)).catch((e: unknown) => e);
  expect(existsSync(ssh + ".called")).toBe(false);
  expect(direct).toMatchObject({ name: "GitConfigRefused", key: "extensions.partialclone" });
  for (const error of errors)
    expect(error).toMatchObject({
      status: "rejected",
      reason: { name: "GitConfigRefused", key: "extensions.partialclone" },
    });
});

async function withSentinel(check: (fifo: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "include-"));
  const fifo = join(dir, "config"),
    marker = join(dir, "opened");
  expect(Bun.spawnSync(["mkfifo", fifo]).success).toBe(true);
  // The shell opens the FIFO before touching the marker. Invalid syntax stops a reader on its first read.
  const writer = Bun.spawn(["/bin/sh", "-c", 'exec 3>"$1"; : >"$2"; echo "[" >&3', "writer", fifo, marker]);
  try {
    await check(fifo);
  } finally {
    writer.kill("SIGKILL");
    await writer.exited;
    expect(existsSync(marker)).toBe(false);
  }
}

test.each(["include.path", "includeif.gitdir:/.path"])(
  "include outside repository via %s is never read",
  async (key) => {
    const { repo } = await repository();
    await withSentinel(async (fifo) => {
      await git(repo, ["config", key, fifo]);
      const direct = await run(repo, ["git", "status"]).catch((error: unknown) => error);
      expect(direct).toMatchObject({
        name: "GitConfigRefused",
        key: key === "include.path" ? key : "includeIf.<condition>.path",
      });
      const result = await validateBase(repo, "example", "main", new Redactor());
      expect(result).toMatchObject({
        reject: {
          details: {
            reason: "change_invalid",
            output: expect.stringContaining(key === "include.path" ? key : "includeIf.<condition>.path"),
          },
        },
      });
    });
  },
  5000,
);

test("lazy-fetch switch is required and checked once per program", () => {
  const old = script(
    join(mkdtempSync(join(tmpdir(), "git-")), "git"),
    'echo "$*" >> "$0.calls"\n[ "$1" = --no-lazy-fetch ] && exit 129\nexit 0',
  );
  for (let i = 0; i < 2; i++) expect(() => requireLazyFetchSwitch(old)).toThrow(GitUnavailable);
  expect(readFileSync(old + ".calls", "utf8")).toBe("--no-lazy-fetch version\n");
  requireLazyFetchSwitch("/usr/bin/git");
});

test("pinned environment ignores inherited Git variables", async () => {
  const { repo, baseSha } = await repository();
  const file = script(join(repo, "fixture"));
  const keys = ["GIT_DIR", "GIT_SSH_COMMAND", "GIT_CONFIG_PARAMETERS", "GIT_EXEC_PATH"];
  const before = keys.map((key) => process.env[key]);
  try {
    for (const key of keys) process.env[key] = file;
    expect((await git(repo, ["rev-parse", "HEAD"])).toString().trim()).toBe(baseSha);
    expect(existsSync(file + ".called")).toBe(false);
  } finally {
    keys.forEach((key, i) => {
      const value = before[i];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }
});

test("pinned environment refuses caller overrides before spawn", async () => {
  const spawn = spyOn(Bun, "spawn");
  spawn.mockClear();
  try {
    for (const key of ["PATH", "GIT_SSH_COMMAND", "GIT_CONFIG_COUNT", "HOME", "GIT_NO_LAZY_FETCH"]) {
      const refusal = await run(tmpdir(), ["git", "version"], { [key]: "0" }).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(GitEnvRefused);
    }
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    spawn.mockRestore();
  }
});

test("pinned environment fixes ssh and disables lazy fetch even for direct callers", async () => {
  const { repo } = await repository();
  await git(repo, ["config", "core.sshCommand", script(join(repo, "ssh"))]);
  const spawn = spyOn(Bun, "spawn");
  spawn.mockClear();
  try {
    const result = await run(repo, ["git", "config", "core.sshCommand"], {
      ...pinned(repo),
      GIT_CONFIG_GLOBAL: "/dev/null",
    });
    expect(result.output.trim()).toBe("/usr/bin/ssh");
    const call = spawn.mock.calls.at(-1);
    expect(call?.[0]).toEqual(["/usr/bin/git", "config", "core.sshCommand"]);
    expect(call?.[1]?.env).toMatchObject({ PATH: "/usr/bin:/bin", GIT_NO_LAZY_FETCH: "1" });
  } finally {
    spawn.mockRestore();
  }
});

test("pinned environment keeps repository signing keys visible to the consumer's configuration check", async () => {
  const { repo } = await repository();
  const list = async () =>
    (await run(repo, ["git", "config", "--includes", "--name-only", "-z", "--list"], pinned(repo))).bytes
      .toString()
      .split("\0");
  expect(await list()).not.toContain("gpg.program");
  await git(repo, ["config", "gpg.program", "fixture"]);
  expect(await list()).toContain("gpg.program");
});

async function origin(repo: string) {
  const remote = repo + ".git";
  expect((await run(repo, ["git", "clone", "--bare", repo, remote])).ok).toBe(true);
  await git(repo, ["remote", "add", "origin", remote]);
  return remote;
}
async function attributes(driver: string) {
  const { repo } = await repository();
  writeFileSync(join(repo, ".gitattributes"), "*.md filter=" + driver + "\n");
  await git(repo, ["add", ".gitattributes"]);
  await git(repo, ["commit", "-m", "test: set attributes"]);
  const baseSha = (await git(repo, ["rev-parse", "HEAD"])).toString().trim();
  return { repo, baseSha, ...naming(repo, "example", 1) };
}
test("planted programs never run during dispatch work", async () => {
  const lane = await attributes("x");
  const { repo } = lane;
  await origin(repo);
  const dir = mkdtempSync(join(tmpdir(), "programs-"));
  const programs = [script(join(dir, "post-checkout"))];
  for (const key of ["core.fsmonitor", "filter.x.smudge", "gpg.program", "core.sshCommand"]) {
    const file = script(join(dir, key));
    programs.push(file);
    await git(repo, ["config", key, file]);
  }
  await git(repo, ["config", "core.hooksPath", dir]);
  await git(repo, ["config", "commit.gpgSign", "true"]);
  expect((await digest(repo)).headSha).toBe(lane.baseSha);
  expect(await createTree(lane)).toEqual({ kind: "completed" });
  const candidate = await makeCandidate(lane, tid("attempt", 1), 1, "main", await digest(lane));
  expect(candidate.targetSha).toBe(lane.baseSha);
  expect(programs.filter((file) => existsSync(file + ".called"))).toEqual([]);
}, 30000);

test.each([
  ["include.path", "include.path"],
  ["includeif.gitdir:/.path", "includeIf.<condition>.path"],
  ["extensions.partialclone", "extensions.partialclone"],
  ["remote.other.promisor", "remote.<name>.promisor"],
  ["remote.other.uploadpack", "remote.<name>.uploadpack"],
  ["remote.other.receivepack", "remote.<name>.receivepack"],
  ["remote.other.vcs", "remote.<name>.vcs"],
  ["credential.https://example.invalid.helper", "credential.<url>.helper"],
  ["core.gitproxy", "core.gitproxy"],
  ["core.alternaterefscommand", "core.alternaterefscommand"],
  ["merge.x.driver", "merge.<driver>.driver"],
  ["diff.x.command", "diff.<driver>.command"],
  ["diff.x.textconv", "diff.<driver>.textconv"],
  ["extensions.worktreeconfig", "extensions.worktreeconfig"],
  ["config", "config"],
])(
  "refused configuration: %s",
  async (key, label) => {
    const { repo } = await repository();
    const file = join(repo, ".git/config");
    const value = "https://x:tok-123@example.invalid";
    await withSentinel(async (fifo) => {
      if (key !== "config")
        expect(
          (await run("/", ["git", "config", "--file", file, key, key.startsWith("include") ? fifo : value])).ok,
        ).toBe(true);
      appendFileSync(file, '\n[include]\n path = "' + fifo + '"\n');
      if (key === "config") {
        renameSync(file, repo + ".config");
        symlinkSync(repo + ".config", file);
      }
      const spawn = spyOn(Bun, "spawn");
      spawn.mockClear();
      try {
        const failure = await git(repo, ["rev-parse", "HEAD"]).catch((e: unknown) => e);
        expect(failure).toMatchObject({
          name: "GitConfigRefused",
          key: label,
          message: expect.stringContaining(label),
        });
        expect(String(failure)).not.toContain("tok-123");
        expect(spawn.mock.calls.map(([args, opts]) => [args, opts?.cwd])).toEqual(
          key === "config"
            ? []
            : [[["/usr/bin/git", "config", "--file", file, "--no-includes", "--name-only", "--list", "-z"], "/"]],
        );
      } finally {
        spawn.mockRestore();
      }
    });
  },
  15000,
);

test("listing cache shares only unchanged configuration within one operation", async () => {
  const { repo } = await repository();
  const spawn = spyOn(Bun, "spawn");
  spawn.mockClear();
  const read = () => git(repo, ["rev-parse", "HEAD"]);
  const listings = () =>
    spawn.mock.calls.filter(([args]) => Array.isArray(args) && args.includes("--no-includes")).length;
  try {
    await read();
    await gitOperation(async () => {
      await Promise.all([read(), read()]);
      expect(listings()).toBe(2);
      appendFileSync(join(repo, ".git/config"), "\n[core]\n gitProxy = fixture\n");
      expect(await read().catch((e: unknown) => e)).toMatchObject({ name: "GitConfigRefused", key: "core.gitproxy" });
      expect(listings()).toBe(3);
    })();
  } finally {
    spawn.mockRestore();
  }
});

test("LFS filters stay inert during validation and checkout", async () => {
  const lane = await attributes("lfs");
  const dir = mkdtempSync(join(tmpdir(), "lfs-"));
  const drivers = ["clean", "smudge", "process"];
  for (const driver of drivers) await git(lane.repo, ["config", "filter.lfs." + driver, script(join(dir, driver))]);
  await git(lane.repo, ["config", "filter.lfs.required", "true"]);
  expect(await validateBase(lane.repo, "example", "main", new Redactor())).toMatchObject({
    base: { baseSha: lane.baseSha },
  });
  expect(await createTree(lane)).toEqual({ kind: "completed" });
  expect(drivers.filter((driver) => existsSync(join(dir, driver + ".called")))).toEqual([]);
}, 30000);

test("local transport fetches the target and preserves the remote transaction hook", async () => {
  const { repo, baseSha } = await repository();
  const remote = await origin(repo);
  await git(repo, ["commit", "--allow-empty", "-m", "test: advance local branch"]);
  const candidate = await makeCandidate(repo, tid("attempt", 1), 1, "main", await digest(repo));
  expect(candidate.targetSha).toBe(baseSha);
  expect(candidate.headSha).not.toBe(baseSha);
  const hook = script(join(remote, "hooks/reference-transaction"), 'echo "$1" >> "$0.log"\ncat >/dev/null');
  const ref = "refs/heads/change/example";
  const push = await run(repo, ["git", "push", "origin", candidate.candidateSha + ":" + ref], pinned(repo));
  expect(push.ok).toBe(true);
  expect(
    readFileSync(hook + ".log", "utf8")
      .split("\n")
      .filter((phase) => phase === "committed"),
  ).toHaveLength(1);
  expect((await run(remote, ["git", "rev-parse", ref])).output.trim()).toBe(candidate.candidateSha);
}, 30000);
