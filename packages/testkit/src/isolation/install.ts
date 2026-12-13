// Installs every isolation guard (ADR 0003 §2.4). Fail closed: any guard hit fails the run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { scrubEnv } from "./env.ts";
import { installFsGuard } from "./fs-guard.ts";
import { isolateHome } from "./home.ts";
import { installNetworkGuard } from "./network-guard.ts";
import { protectedRoots } from "./paths.ts";
import { createRoot, type Reaped } from "./roots.ts";
import { installSpawnGuard, installStandIns } from "./spawn-guard.ts";
import { createViolationLog, type ViolationLog } from "./violations.ts";

export interface Isolation {
  readonly root: string;
  /** Settles when the detached worker reaping stale roots at startup has ended (roots.ts). */
  readonly reaped: Promise<Reaped>;
  readonly home: string;
  readonly tmp: string;
  readonly realHome: string;
  readonly protectedRoots: readonly string[];
  readonly log: ViolationLog;
}

/** Extra homes whose agent directories are protected too (additive only; used by guard self-tests). */
const extraHomes = (): string[] =>
  (process.env["TT_GUARD_EXTRA_HOMES"] ?? "").split(path.delimiter).filter((entry) => entry.length > 0);

export function installIsolation(): Isolation {
  // The real home comes from the user database, not from $HOME, which a caller could have changed.
  const realHome = os.userInfo().homedir;
  const roots = protectedRoots([realHome, ...extraHomes()]);
  // Read before the scrub drops TMPDIR: a nested run (guard self-tests) then lives inside its
  // parent's root and goes away with it, instead of piling up in /tmp.
  const tmpBase = fs.realpathSync(os.tmpdir());

  scrubEnv(process.env);

  // Reaps roots of ended runs first (a run never removes its own root), then marks the new one.
  const { root, reaped } = createRoot(tmpBase);
  const log = createViolationLog(path.join(root, "violations.log"));
  const { home, tmp } = isolateHome(root);
  const binDir = path.join(root, "bin");
  installStandIns(binDir, log);

  installFsGuard(roots, log);
  installSpawnGuard(binDir, log);
  installNetworkGuard(log);

  return { root, reaped, home, tmp, realHome, protectedRoots: roots, log };
}
