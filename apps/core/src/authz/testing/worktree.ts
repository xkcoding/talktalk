// A real worktree in the isolated temp dir, with a mandate rooted at it, for end-to-end
// normalize → decide tests (the cross-review reproducers and the property suites).
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Action } from "../action.ts";
import { matcherFor } from "../grants/match.ts";
import type { Grant, Mandate } from "../mandate/model.ts";
import { nodeFs, type NormalizeContext } from "../normalize/fs.ts";
import { normalize, type Normalized } from "../normalize/normalize.ts";
import { decide, type Decision } from "../pipeline/decide.ts";
import type { TemplateScopeValue } from "../templates/model.ts";
import { grant, mandate, scope, template } from "./builders.ts";

export interface RealWorktree {
  readonly root: string;
  readonly ctx: NormalizeContext;
  write(name: string, content: string, executable?: boolean): void;
  normalize(command: string | readonly string[]): Normalized;
  /** The normalized action; throws on a normalization error. */
  action(command: string | readonly string[]): Action;
  mandate(overrides?: Partial<TemplateScopeValue>, grants?: readonly Grant[]): Mandate;
  decide(request: unknown, overrides?: Partial<TemplateScopeValue>, grants?: readonly Grant[]): Decision;
}

/** Runners outside the worktree on the test PATH, so `node`/`bun`/`python3 <file>` resolve on any machine. */
const FAKE_RUNNERS = ["node", "bun", "python3"];

/**
 * The effective environment of the lane's commands (round 5 F5, F7): PATH is a runner directory beside
 * the worktree, then /usr/bin and /bin; HOME and TMPDIR are siblings of the worktree. `env` adds to it.
 */
export function laneEnv(base: string, env: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { PATH: `${base}/bin:/usr/bin:/bin`, HOME: `${base}/home`, TMPDIR: `${base}/tmp`, ...env };
}

export function realWorktree(
  files: Readonly<Record<string, string>> = {},
  env: Readonly<Record<string, string>> = {},
): RealWorktree {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "authz-wt-")));
  const root = path.join(base, "wt");
  for (const dir of ["wt", "bin", "home", "tmp"]) mkdirSync(path.join(base, dir));
  for (const runner of FAKE_RUNNERS) {
    writeFileSync(path.join(base, "bin", runner), "#!/bin/sh\n");
    chmodSync(path.join(base, "bin", runner), 0o755);
  }
  const ctx: NormalizeContext = { worktree: root, fs: nodeFs, env: laneEnv(base, env), home: path.join(base, "home") };
  const write = (name: string, content: string, executable = false) => {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    if (executable) chmodSync(file, 0o755);
  };
  // A plain repository config without helpers, unless the test supplies its own `.git`.
  const own = Object.keys(files).some((name) => name === ".git" || name.startsWith(".git/"));
  if (!own) write(".git/config", "[core]\n\tbare = false\n");
  for (const [name, content] of Object.entries(files)) write(name, content);
  const run = (command: string | readonly string[]) => normalize({ type: "command", command, cwd: root }, ctx);
  const held = (overrides: Partial<TemplateScopeValue> = {}, grants: readonly Grant[] = []) =>
    mandate({ worktree: root, template: template({ scope: scope(overrides) }) }, { grants });
  return {
    root,
    ctx,
    write,
    normalize: run,
    action(command) {
      const result = run(command);
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.detail}`);
      return result.action;
    },
    mandate: held,
    decide(request, overrides, grants) {
      const action = typeof request === "string" || Array.isArray(request) ? run(request) : normalize(request, ctx);
      return decide({ action, mandate: held(overrides, grants) });
    },
  };
}

/**
 * Grant the command as it is now, apply `change`, and decide it again under that grant. Throws when no
 * grant is possible before the change (round 2 test survivors: a test that meant to exercise a grant
 * must not pass silently because the digest was null all along).
 */
export function grantedThenChanged(wt: RealWorktree, command: readonly string[], change: () => void): Decision {
  const matcher = matcherFor(wt.action(command));
  if (matcher === undefined) throw new Error(`${command.join(" ")} is not grantable before the change`);
  change();
  return decide({ action: wt.normalize(command), mandate: wt.mandate({}, [grant(matcher)]) });
}
