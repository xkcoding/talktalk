import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { requestedDirectory, SOCKET_ROOT_MARKER } from "./socket-root.ts";

export async function withSocketEnvironment(base: string, run: () => void | Promise<void>) {
  const previous = process.env["TT_TEST_SOCKET_ROOT"];
  try {
    process.env["TT_TEST_SOCKET_ROOT"] = base;
    await run();
  } finally {
    if (previous === undefined) delete process.env["TT_TEST_SOCKET_ROOT"];
    else process.env["TT_TEST_SOCKET_ROOT"] = previous;
  }
}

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

// Resolve the system temp directory only if neither local parent can hold the exact-length fixture.
function scratchParent(requested: string | undefined, bytes: number, label: string) {
  const fits = (dir: string) => Buffer.byteLength(path.join(dir, SOCKET_ROOT_MARKER + "XXXXXX", label)) <= bytes;
  if (requested && fits(requested)) return requested;
  const isolated = realpathSync(tmpdir());
  if (fits(isolated)) return isolated;
  return realpathSync("/tmp");
}

export async function withSocketBases(run: (base: (bytes: number, label?: string) => string) => void | Promise<void>) {
  const override = process.env["TT_TEST_SOCKET_ROOT"];
  const requested = override ? requestedDirectory(override) : undefined;
  const scratches = new Map<string, string>();
  const bases: string[] = [];
  try {
    await run((bytes, label = "base") => {
      const parent = scratchParent(requested, bytes, label);
      let scratch = scratches.get(parent);
      if (!scratch) {
        scratch = mkdtempSync(path.join(parent, SOCKET_ROOT_MARKER));
        scratches.set(parent, scratch);
      }
      const prefix = path.join(scratch, label);
      const dir = prefix + "x".repeat(bytes - Buffer.byteLength(prefix));
      mkdirSync(dir, { mode: 0o700 });
      bases.push(dir);
      return dir;
    });
    // Inspect before deleting the fixture so its cleanup cannot hide a leaked probe root.
    for (const dir of bases) assert.deepEqual(readdirSync(dir), []);
  } finally {
    for (const scratch of scratches.values()) rmSync(scratch, { recursive: true, force: true });
  }
}
