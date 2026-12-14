import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { endpointPath } from "../bind.ts";

export const SOCKET_ROOT_MARKER = ".transport-";

interface SocketRootOptions {
  override?: string | undefined;
  fallbacks?: readonly string[];
  realpath?: (base: string) => string;
  mkdtemp?: (prefix: string) => string;
}

const fits = (root: string): boolean => {
  try {
    return endpointPath(root, "helper").length > 0; // the longer of the two socket names
  } catch {
    return false;
  }
};

// Use the requested base exclusively when provided. Binding rejects symlinked ancestors.
export function socketRoot(
  {
    override,
    fallbacks = [tmpdir(), "/private/tmp"],
    realpath = realpathSync,
    mkdtemp = mkdtempSync,
  }: SocketRootOptions = { override: process.env["TT_TEST_SOCKET_ROOT"] },
): string {
  const bases = (override ? [override] : fallbacks).map((dir) => realpath(dir));
  const base = bases.find((dir) => fits(path.join(dir, SOCKET_ROOT_MARKER + "XXXXXX")));
  if (base === undefined) {
    throw new Error(`no socket root keeps <root>/run/lanes.sock under 104 bytes; tried ${bases.join(", ")}`);
  }
  return mkdtemp(path.join(base, SOCKET_ROOT_MARKER));
}

export async function withSocketRoot(run: (root: string) => void | Promise<void>, options?: SocketRootOptions) {
  const root = socketRoot(options);
  try {
    chmodSync(root, 0o700);
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
