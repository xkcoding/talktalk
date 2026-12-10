// @talktalk/testkit — test-only helpers. Importing it outside the isolation preload throws.
import type { Isolation } from "./isolation/install.ts";

export { isAllowedEnvName } from "./isolation/env.ts";
export { isLoopbackHost } from "./isolation/network-guard.ts";
export { isProtectedPath, protectedRoots } from "./isolation/paths.ts";
export { BLOCKED_COMMANDS, shellCommandWords } from "./isolation/spawn-guard.ts";
export { repoFiles } from "./repo-files.ts";
export { checkInvariantRegistry, collectInvariantRefs, type RegistryProblem } from "./invariants.ts";
export type { Isolation };

/** The active isolation; throws when the preload did not run (fail closed). */
export function isolation(): Isolation {
  const active: unknown = Reflect.get(globalThis, Symbol.for("talktalk.isolation"));
  if (!isIsolation(active)) {
    throw new Error(
      "talktalk test isolation is not active: run tests through a bunfig.toml that preloads @talktalk/testkit/preload",
    );
  }
  return active;
}

const isIsolation = (value: unknown): value is Isolation =>
  typeof value === "object" && value !== null && "protectedRoots" in value && "log" in value;
