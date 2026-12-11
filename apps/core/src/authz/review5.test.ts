// Reproducers from the fifth cross-review round of authz-mandates (Codex F1, F4): classification reads
// no file contents, and a vetted reader's input must be regular files named on the command line.
import { describe, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";

import { matcherFor } from "./grants/match.ts";
import { nodeFs, type FsPort } from "./normalize/fs.ts";
import { normalize } from "./normalize/normalize.ts";
import { decide } from "./pipeline/decide.ts";
import { grant } from "./testing/builders.ts";
import { realWorktree } from "./testing/worktree.ts";

const exact = (argv: readonly string[]) => ({ exec: { allow: [argv], deny: [] } });
const FILES = { ".env": "PLACEHOLDER=1\n", "README.md": "r\n", "a.txt": "a\n", "b.txt": "b\n", "src/x.ts": "x\n" };

function withFifo(wt: ReturnType<typeof realWorktree>): void {
  const made = Bun.spawnSync(["/usr/bin/mkfifo", `${wt.root}/fifo`]);
  if (made.exitCode !== 0) throw new Error("mkfifo failed");
}

describe("round 5 F1: classification reads no file contents", () => {
  test.each(
    [
      ["grep", "x", ".env"],
      ["cat", "README.md"],
      ["grep", "x", "src"],
      ["diff", "a.txt", "b.txt"],
      ["head", "-c", "1", "fifo"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 5 F1: normalizing `$text` performs zero content reads", ({ argv }) => {
    const wt = realWorktree(FILES);
    withFifo(wt);
    const reads: string[] = [];
    const spy: FsPort = {
      ...nodeFs,
      readFile(path) {
        reads.push(path);
        return nodeFs.readFile(path);
      },
    };
    const result = normalize({ type: "command", command: argv, cwd: wt.root }, { ...wt.ctx, fs: spy });
    expect(result.ok).toBe(true);
    expect(reads).toEqual([]);
  });
});

describe("round 5 F4: vetted readers read only regular files named on the command line", () => {
  test.each(
    [
      ["cat", "fifo"],
      ["head", "-c", "1", "fifo"],
      ["wc", "-c", "fifo"],
      ["uniq", "fifo"],
      ["cut", "-f", "1", "fifo"],
      ["cat", "-"],
      ["cat"],
      ["grep", "x"],
      ["grep", "-e", "x"],
      ["cat", "/dev/zero"],
      ["cat", "link"],
      ["diff", "a.txt", "-"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 5 F4: `$text` is not allowed by exact argv and not grantable", ({ argv }) => {
    const wt = realWorktree(FILES);
    withFifo(wt);
    symlinkSync(`${wt.root}/README.md`, `${wt.root}/link`);
    expect(matcherFor(wt.action(argv))).toBeUndefined();
    expect(wt.decide(argv, exact(argv)).outcome).toBe("owner");
  });

  test("round 5 F4: a grant for `cat data.txt` does not allow it once data.txt links to /dev/zero", () => {
    const wt = realWorktree({ ...FILES, "data.txt": "d\n" });
    const argv = ["cat", "data.txt"];
    const matcher = matcherFor(wt.action(argv));
    if (matcher === undefined) throw new Error("cat data.txt is grantable while data.txt is a regular file");
    wt.write("data.txt", "");
    Bun.spawnSync(["/bin/rm", `${wt.root}/data.txt`]);
    symlinkSync("/dev/zero", `${wt.root}/data.txt`);
    expect(decide({ action: wt.normalize(argv), mandate: wt.mandate({}, [grant(matcher)]) }).outcome).toBe("owner");
  });

  test.each(
    [
      ["cat", "README.md"],
      ["grep", "x", "README.md"],
      ["grep", "-e", "x", "README.md", "a.txt"],
      ["diff", "a.txt", "b.txt"],
      ["ls", "-l", "fifo"],
      ["stat", "fifo"],
      ["echo", "hi"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("round 5 F4 (control): `$text` is allowed by exact argv", ({ argv }) => {
    const wt = realWorktree(FILES);
    withFifo(wt);
    expect(wt.decide(argv, exact(argv)).outcome).toBe("allow");
  });
});
