import { lstatSync, realpathSync } from "node:fs";
import { basename, join, relative } from "node:path";

import { COMMANDS, fields, type Infer, type RepoCheck } from "@talktalk/protocol";

import { failure } from "../store/errors.ts";
import type { Handler, JsonObject } from "../store/types.ts";
import { detectDefaults } from "../verify/default-checks.ts";
import { REPO } from "./records.ts";

interface Paths {
  root: string;
  home: string;
}

function containsPath(parent: string, child: string) {
  const fromParent = relative(parent, child);
  return fromParent !== ".." && !fromParent.startsWith("../");
}

function acceptedPath(input: string, { root, home }: Paths) {
  try {
    const path = realpathSync.native(input);
    if (!fields.absPath.decode(path).ok) return undefined;
    const ownerHome = realpathSync.native(home);
    // This also rejects / before probing for project files there.
    if (containsPath(path, ownerHome) || containsPath(realpathSync.native(root), path)) return undefined;
    const first = relative(ownerHome, path).split("/")[0];
    if (first !== ".." && (first?.startsWith(".") || first === "Library")) return undefined;
    if ([path, join(path, ".git"), join(path, "openspec")].every((dir) => lstatSync(dir).isDirectory())) return path;
  } catch {
    // Treat unreadable paths like missing directories. Never echo filesystem errors.
  }
  return undefined;
}

export function addRepo(paths: Paths): Handler<JsonObject> {
  return (ctx) => {
    const decoded = COMMANDS["repo.add"].args.decode(ctx.command.args);
    const path = decoded.ok && acceptedPath(decoded.value.path, paths);
    if (!path)
      return {
        reject: failure("invalid_args", "Expected an accessible project with .git and openspec directories", {
          field: "path",
        }),
      };
    const existing = ctx.records(REPO).find((record) => record.fields["path"] === path);
    if (existing) return { result: { repoId: existing.id } };
    const repoId = ctx.newId("repo");
    const label = basename(path).slice(0, 200);
    return {
      result: { repoId },
      records: [
        {
          op: "insert",
          kind: REPO,
          id: repoId,
          decider: "owner",
          fields: { path, label, detected: detectedChecks(path), confirmed: null, changes: null },
        },
      ],
    };
  };
}
function detectedChecks(path: string): Infer<typeof RepoCheck>[] {
  try {
    const used = new Set<string>();
    return detectDefaults(path).map(({ command }) => {
      const base = command
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, 64);
      let id = base;
      for (let index = 2; used.has(id); index++) {
        const suffix = "-" + index;
        id = base.slice(0, 64 - suffix.length) + suffix;
      }
      used.add(id);
      return { id, argv: command.split(" "), source: "detected", sideEffects: "none" };
    });
  } catch {
    // A broken definition file must not prevent manual check selection.
    return [];
  }
}
