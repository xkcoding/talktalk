import { lstatSync, realpathSync } from "node:fs";
import { basename, join, relative } from "node:path";

import { COMMANDS, fields } from "@talktalk/protocol";

import { failure } from "../store/errors.ts";
import type { Handler, JsonObject } from "../store/types.ts";
import { REPO } from "./records.ts";

interface Paths {
  root: string;
  home: string;
}

function acceptedPath(input: string, { root, home }: Paths) {
  try {
    const path = realpathSync.native(input);
    if (!fields.absPath.decode(path).ok) return undefined;
    const fromRoot = relative(realpathSync.native(root), path);
    if (fromRoot !== ".." && !fromRoot.startsWith("../")) return undefined;
    const first = relative(realpathSync.native(home), path).split("/")[0];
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
          fields: { path, label, detected: [], confirmed: null, changes: null },
        },
      ],
    };
  };
}
