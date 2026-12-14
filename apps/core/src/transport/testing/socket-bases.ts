import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";

// Record creation attempts independently of resolution. Only explicitly writable bases can create roots.
export function creationProbe(writable?: string) {
  const attempts: string[] = [];
  function mkdtemp(prefix: string) {
    const dir = path.dirname(prefix);
    attempts.push(dir);
    if (dir !== writable) throw Object.assign(new Error("denied"), { code: "EPERM" });
    return mkdtempSync(prefix);
  }
  return { attempts, mkdtemp };
}

// The isolated TMPDIR can already exceed the entire socket budget. Linux CI has no /private/tmp.
export async function withSocketBases(run: (base: (bytes: number, label?: string) => string) => Promise<void>) {
  const temp = realpathSync(process.platform === "darwin" ? "/private/tmp" : "/tmp");
  const scratch = mkdtempSync(path.join(temp, "socket-bases-"));
  const bases: string[] = [];
  try {
    await run((bytes, label = "base") => {
      const prefix = path.join(scratch, label);
      const dir = prefix + "x".repeat(bytes - Buffer.byteLength(prefix));
      mkdirSync(dir, { mode: 0o700 });
      bases.push(dir);
      return dir;
    });
    // Inspect before deleting the fixture so its cleanup cannot hide a leaked probe root.
    for (const dir of bases) assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
