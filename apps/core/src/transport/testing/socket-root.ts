import { chmodSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { BindError, endpointPath } from "../bind.ts";

export const SOCKET_ROOT_MARKER = ".tp";

interface SocketRootOptions {
  override?: string | undefined;
  fallbacks?: readonly string[];
  realpath?: (base: string) => string;
  mkdtemp?: (prefix: string) => string;
}

// Ask production about the longer endpoint before creating anything. Only the diagnostic
// needs to reconstruct the path that endpointPath refused to return.
function rejectedLength(prefix: string): number | undefined {
  const root = prefix + "XXXXXX";
  try {
    endpointPath(root, "helper");
    return undefined;
  } catch (error) {
    if (!(error instanceof BindError) || error.code !== "path_too_long") throw error;
    return Buffer.byteLength(path.join(root, "run", "lanes.sock"));
  }
}

export function requestedDirectory(base: string, realpath: (base: string) => string = realpathSync): string {
  try {
    if (!path.isAbsolute(base)) throw new Error("expected an absolute path");
    const resolved = realpath(base);
    if (!statSync(resolved).isDirectory()) throw new Error("expected a directory");
    return resolved;
  } catch (error) {
    throw new Error(`Invalid TT_TEST_SOCKET_ROOT ${JSON.stringify(base)}: ${String(error)}`, { cause: error });
  }
}

// Resolve each candidate only when needed. Binding rejects symlinked ancestors.
export function socketRoot(options: SocketRootOptions = {}): string {
  const { fallbacks = [tmpdir(), "/private/tmp"], realpath = realpathSync, mkdtemp = mkdtempSync } = options;
  const override = "override" in options ? options.override : process.env["TT_TEST_SOCKET_ROOT"];
  const failures: string[] = [];
  const requested = override ? requestedDirectory(override, realpath) : undefined;
  const candidates = override ? [override, ...fallbacks] : fallbacks;
  for (const [index, base] of candidates.entries()) {
    const preferred = index === 0 ? requested : undefined;
    try {
      const prefix = path.join(preferred ?? realpath(base), SOCKET_ROOT_MARKER);
      const bytes = rejectedLength(prefix);
      if (bytes === undefined) return mkdtemp(prefix);
      failures.push(`${base} (${bytes} bytes)`);
    } catch (error) {
      const reason = error && typeof error === "object" && "code" in error ? String(error.code) : String(error);
      if (preferred)
        throw new Error(`Cannot create root in TT_TEST_SOCKET_ROOT ${JSON.stringify(base)}: ${reason}`, {
          cause: error,
        });
      failures.push(`${base} (${reason})`);
    }
  }
  throw new Error(`no socket root keeps <root>/run/lanes.sock under 104 bytes: ${failures.join(" | ")}`);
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
