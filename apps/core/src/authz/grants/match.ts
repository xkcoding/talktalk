// Grant matchers (design.md D5; spec "Grants", "Allow only inside scope with an exact match";
// INV-AUTHZ-007, INV-AUTHZ-010): exact argv + cwd (+ content digest for interpreters), one network
// destination (with its method), or the exact ordered file changes: (kind, source, destination) each,
// plus the ordered paths (both names of each; round 2 N4, N8).
// No wildcards. A null digest never matches.
import type { Action, FileChange } from "../action.ts";
import type { Grant, GrantMatcher } from "../mandate/model.ts";

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * An exec action a grant may cover: an interpreter with a content digest, or a vetted read-only
 * invocation (rules/readonly.ts; no option naming a file) that reads nothing below a directory.
 * Round 4 (owner decision 2026-12-11): every other program asks the owner every time.
 */
const execGrantable = (action: Action): boolean =>
  action.interpreter ? action.contentDigest !== null : action.readOnly === true && action.recursiveRead === false;

/** The exact matcher a grant for `action` would hold, or `undefined` if no grant could ever match it. */
export function matcherFor(action: Action): GrantMatcher | undefined {
  switch (action.kind) {
    case "exec":
      if (!execGrantable(action)) return undefined;
      return {
        type: "exec",
        argv: action.argv,
        cwd: action.cwd,
        digest: action.interpreter ? action.contentDigest : null,
      };
    case "network": {
      // Round 3 F7: a request whose method is unknown is never grantable (owner every time).
      const method = action.network?.method;
      if (action.network === undefined || method === undefined) return undefined;
      const { host, port, protocol } = action.network;
      return { type: "network", host, port, protocol, method };
    }
    case "write":
    case "create":
    case "delete":
    case "move":
      // Round 2 N8: without its ordered change list a file change cannot be bound exactly.
      if (action.paths.length === 0 || action.changes === undefined) return undefined;
      return { type: "path", kind: action.kind, paths: action.paths, changes: action.changes };
    default:
      return undefined;
  }
}

/** Whether `matcher` matches `action` exactly. */
export function matches(matcher: GrantMatcher, action: Action): boolean {
  switch (matcher.type) {
    case "exec":
      if (action.kind !== "exec" || action.cwd !== matcher.cwd || !sameList(action.argv, matcher.argv)) return false;
      if (!execGrantable(action)) return false;
      return action.interpreter
        ? action.contentDigest !== null && matcher.digest === action.contentDigest
        : matcher.digest === null;
    case "network": {
      const destination = action.network;
      return (
        action.kind === "network" &&
        destination !== undefined &&
        destination.host === matcher.host &&
        destination.port === matcher.port &&
        destination.protocol === matcher.protocol &&
        destination.method !== undefined &&
        destination.method === matcher.method
      );
    }
    case "path":
      break;
  }
  // The exact ordered path list: a move is (source, destination), so b → a never matches a → b, and a
  // subset or reordering of the granted paths is a different operation (review #10). The ordered
  // change list keeps each change's kind and move boundary, which the flat list loses (round 2 N8).
  return (
    action.kind === matcher.kind &&
    sameList(action.paths, matcher.paths) &&
    action.changes !== undefined &&
    sameChanges(action.changes, matcher.changes)
  );
}

const sameChanges = (a: readonly FileChange[], b: readonly FileChange[]): boolean =>
  a.length === b.length &&
  a.every((change, i) => {
    const other = b[i];
    return (
      other !== undefined &&
      change.kind === other.kind &&
      change.path === other.path &&
      change.movePath === other.movePath
    );
  });

export const matchGrant = (action: Action, grants: readonly Grant[]): Grant | undefined =>
  grants.find((grant) => matches(grant.matcher, action));

/** The exact grant text shown to the owner before choosing "Allow for task". */
export function describeMatcher(matcher: GrantMatcher): string {
  switch (matcher.type) {
    case "exec":
      return `exec ${JSON.stringify(matcher.argv)} in ${matcher.cwd}${matcher.digest === null ? "" : ` with content ${matcher.digest}`}`;
    case "network":
      return `network ${matcher.method ?? "(method unknown)"} ${matcher.host}:${matcher.port}/${matcher.protocol}`;
    case "path":
      break;
  }
  const each = matcher.changes.map((change) =>
    change.movePath === undefined ? `${change.kind} ${change.path}` : `move ${change.path} → ${change.movePath}`,
  );
  return each.join("; ");
}
