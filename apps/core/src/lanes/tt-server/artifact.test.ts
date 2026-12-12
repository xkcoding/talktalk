// artifact.add snapshots (design D6 consumer contract): descriptor walk, immutable copy.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isPlainObject } from "@talktalk/protocol";

import { range, tempDir } from "../testing/support.ts";
import { callId, refusalAudits, removeTtRoots, rigWithTt, send, ttCall } from "../testing/tt.ts";

afterAll(removeTtRoots);

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe("artifact.add hands the core an immutable snapshot, never a mutable path", () => {
  test("the forwarded call names a content snapshot in the control dir that later lane writes do not change", async () => {
    const { socketPath, calls, worktree, artifactDir } = await rigWithTt(() => ({
      ok: true,
      value: { artifactId: "artifact_01JF0000000000000000000001" },
    }));
    await send(socketPath, ttCall("artifact.add", { path: "report.txt", kind: "report" }));
    const digest = sha256("ok\n");
    expect(calls[0]?.args).toEqual({
      path: "report.txt",
      kind: "report",
      snapshot: { file: path.join(artifactDir, digest), sha256: digest, bytes: 3 },
    });
    fs.writeFileSync(path.join(worktree, "report.txt"), "swapped after the call\n");
    fs.rmSync(path.join(worktree, "report.txt"));
    fs.symlinkSync("/etc/hosts", path.join(worktree, "report.txt"));
    expect(fs.readFileSync(path.join(artifactDir, digest), "utf8")).toBe("ok\n");
  });

  test.each([
    ["a hard link to a file outside the worktree", "linked", "not_single_link"],
    ["a directory", "subdir", "not_regular_file"],
    ["a file over the size cap", "big.bin", "too_large"],
  ])("%s is refused and nothing is forwarded", async (_name, file, reason) => {
    const { rig, socketPath, calls, worktree } = await rigWithTt();
    const outside = path.join(tempDir("outside"), "secret.txt");
    fs.writeFileSync(outside, "outside the worktree\n");
    fs.linkSync(outside, path.join(worktree, "linked"));
    fs.mkdirSync(path.join(worktree, "subdir"));
    fs.writeFileSync(path.join(worktree, "big.bin"), Buffer.alloc(2048));
    const audited = refusalAudits(rig);
    const reply = await send(socketPath, ttCall("artifact.add", { path: file }));
    expect(reply).toMatchObject({ ok: false, error: { code: "invalid_args" } });
    expect(await audited).toBe(reason);
    expect(calls).toEqual([]);
  });
});

describe("artifact.add walks the worktree by descriptor, refusing a symlink in any component", () => {
  test("a file reached through a symlinked directory, even one inside the worktree, is refused", async () => {
    const { rig, socketPath, calls, worktree } = await rigWithTt();
    fs.mkdirSync(path.join(worktree, "real"));
    fs.writeFileSync(path.join(worktree, "real", "note.txt"), "inside\n");
    fs.symlinkSync(path.join(worktree, "real"), path.join(worktree, "link"));
    const audited = refusalAudits(rig);
    const reply = await send(socketPath, ttCall("artifact.add", { path: "link/note.txt" }));
    expect(reply).toMatchObject({ ok: false, error: { code: "invalid_args" } });
    expect(await audited).toBe("path_outside_worktree");
    expect(calls).toEqual([]);
  });

  test("swapping an ancestor for a symlink to an outside directory mid-walk never yields outside bytes", async () => {
    const outside = tempDir("outside");
    fs.writeFileSync(path.join(outside, "secret.txt"), "outside credential\n");
    const swap = (worktree: string, depth: number) => {
      if (depth !== 1) return; // after `switch/` was opened, before `secret.txt` is
      fs.renameSync(path.join(worktree, "switch"), path.join(worktree, "switch-old"));
      fs.symlinkSync(outside, path.join(worktree, "switch"));
    };
    const { socketPath, calls, worktree, artifactDir } = await rigWithTt(
      () => ({ ok: true, value: { artifactId: "artifact_01JF0000000000000000000001" } }),
      undefined,
      swap,
    );
    fs.mkdirSync(path.join(worktree, "switch"));
    fs.writeFileSync(path.join(worktree, "switch", "secret.txt"), "inside\n");
    await send(socketPath, ttCall("artifact.add", { path: "switch/secret.txt" }));
    const forwarded = calls[0]?.args;
    const snapshot = isPlainObject(forwarded) ? forwarded["snapshot"] : undefined;
    const file = isPlainObject(snapshot) ? String(snapshot["file"]) : "";
    expect(file.startsWith(artifactDir)).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe("inside\n");
  });
});

describe("artifact.add is admitted before anything is copied", () => {
  test("30 repeats of one artifact call id take one snapshot, shared by the admitted callers", async () => {
    let walks = 0;
    const { socketPath, calls, worktree } = await rigWithTt(
      () => "deferred",
      undefined,
      (_worktree, depth) => {
        if (depth === 1) walks += 1;
      },
    );
    fs.mkdirSync(path.join(worktree, "dir"));
    fs.writeFileSync(path.join(worktree, "dir", "a.txt"), "artifact\n");
    const frame = ttCall("artifact.add", { path: "dir/a.txt" });
    const replies = Array.from({ length: 30 }, () => send(socketPath, frame));
    let answered = 0;
    await new Promise<void>((resolve) => {
      for (const reply of replies)
        void reply.then((value) => {
          answered += 1;
          if (answered === 22) resolve(); // 8 wait on the call id, 22 are refused
          return value;
        });
    });
    expect(walks).toBe(1);
    expect(calls).toHaveLength(1);
  }, 5_000);

  test("an artifact call refused by the waiting-call cap leaves no snapshot behind", async () => {
    const full: { resolve?: () => void } = {};
    const sixtyFour = new Promise<void>((resolve) => (full.resolve = resolve));
    const { socketPath, calls, worktree, artifactDir, sendEach } = await rigWithTt(() => {
      if (calls.length >= 64) full.resolve?.();
      return "deferred";
    });
    await sendEach(
      range(1, 64).map((n) => ttCall("report", { kind: "progress", summary: `r${n}` }, { callId: callId(n) })),
    );
    await sixtyFour;
    fs.writeFileSync(path.join(worktree, "late.txt"), "late\n");
    const reply = await send(socketPath, ttCall("artifact.add", { path: "late.txt" }, { callId: callId(65) }));
    expect(reply).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(fs.existsSync(artifactDir) ? fs.readdirSync(artifactDir) : []).toEqual([]);
  }, 5_000);
});
