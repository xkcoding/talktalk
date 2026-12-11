// fast-check arbitraries over actions and mandates for the pipeline property suites (ADR 0003 §2.4).
import * as fc from "fast-check";

import type { Action, ActionKind } from "../action.ts";
import { matcherFor } from "../grants/match.ts";
import type { Grant, Mandate } from "../mandate/model.ts";
import { parseVetted } from "../rules/readonly.ts";
import { grant, mandateWith, WORKTREE } from "./builders.ts";

const WORDS = [
  "git push pull status diff reset --hard clean -f -fdx checkout -- . restore stash drop config core.hooksPath",
  "--force --force-with-lease +main :old origin main gh pr create merge api -X POST curl -d security ls cat rm",
  "-rf sudo bun run make sh -c node x.ts sendmail op launchctl load src docs --porcelain ghp_synthetic123456789",
  "api_key=synthetic-assigned-value",
]
  .join(" ")
  .split(" ");
const PATHS =
  "src/a.ts docs/b.md AGENTS.md .claude/settings.json .git/hooks/pre-push .github/workflows/ci.yml .env lefthook.yml"
    .split(" ")
    .map((path) => `${WORKTREE}/${path}`)
    .concat(["/etc/hosts", "/Users/o/.ssh/id_ed25519", "/tmp/other"]);
const KINDS: readonly ActionKind[] = [
  "exec",
  "exec",
  "exec",
  "write",
  "create",
  "delete",
  "move",
  "network",
  "git_push",
  "merge",
  "send",
  "secret_use",
  "trust_config",
  "sandbox_widen",
  "question",
  "other",
];
const HOSTS = ["registry.npmjs.org", "api.example.com", "evil.example"];
const DIGESTS = [`sha256:${"a".repeat(64)}`, `sha256:${"b".repeat(64)}`];

export const actionArb: fc.Arbitrary<Action> = fc
  .record({
    kind: fc.constantFrom(...KINDS),
    argv: fc.array(fc.constantFrom(...WORDS), { minLength: 1, maxLength: 6 }),
    paths: fc.uniqueArray(fc.constantFrom(...PATHS), { maxLength: 3 }),
    cwd: fc.constantFrom(WORKTREE, `${WORKTREE}/src`, "/tmp"),
    host: fc.constantFrom(...HOSTS),
    port: fc.constantFrom(443, 8443),
    method: fc.option(fc.constantFrom("GET", "HEAD", "POST", "PUT"), { nil: undefined }),
    interpreter: fc.boolean(),
    digest: fc.option(fc.constantFrom(...DIGESTS), { nil: null }),
  })
  .map(({ kind, argv, paths, cwd, host, port, method, interpreter, digest }): Action => {
    const exec = kind === "exec";
    const contentDigest = exec && interpreter ? digest : null;
    if (kind !== "network") {
      const readOnly = exec && !interpreter && parseVetted(argv)?.namesFile === false;
      return {
        kind,
        cwd,
        paths,
        argv: exec ? argv : [],
        interpreter: exec && interpreter,
        contentDigest,
        readOnly,
        recursiveRead: false,
      };
    }
    const network =
      method === undefined ? { host, port, protocol: "https" } : { host, port, protocol: "https", method };
    return { kind, cwd, paths: [], argv: [], interpreter: false, contentDigest: null, network };
  });

/** A mandate whose allow list, prefix allowlist, deny list, hosts and grants come from `seeds`. */
export const mandateArb = (
  seeds: fc.Arbitrary<readonly Action[]> = fc.array(actionArb, { maxLength: 4 }),
): fc.Arbitrary<Mandate> =>
  fc
    .record({ seeds, prefixLength: fc.integer({ min: 1, max: 3 }), denySome: fc.boolean(), granted: fc.boolean() })
    .map(({ seeds: actions, prefixLength, denySome, granted }) => {
      const argvs = actions.filter((action) => action.argv.length > 0).map((action) => action.argv);
      const grants: Grant[] = [];
      for (const [i, action] of actions.entries()) {
        const matcher = matcherFor(action);
        if (granted && matcher !== undefined) grants.push(grant(matcher, i + 1));
      }
      return mandateWith(
        {
          exec: { allow: argvs, deny: denySome ? argvs.slice(0, 1) : [] },
          prefixAllowlist: argvs.map((argv) => argv.slice(0, prefixLength)),
          network: { hosts: ["registry.npmjs.org"], methods: ["GET"] },
        },
        grants,
      );
    });
