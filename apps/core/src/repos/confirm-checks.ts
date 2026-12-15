import { COMMANDS } from "@talktalk/protocol";

import { failure } from "../store/errors.ts";
import type { Handler, JsonObject } from "../store/types.ts";
import { confirmDefaults } from "../verify/default-checks.ts";
import { REPO } from "./records.ts";

function quote(word: string) {
  // The verifier substitutes this placeholder before running the command.
  if (word === "<id>" || /^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return "'" + word.replaceAll("'", "'\\''") + "'";
}

export const confirmChecks: Handler<JsonObject> = (ctx) => {
  const args = COMMANDS["repo.confirmChecks"].args.decode(ctx.command.args);
  if (!args.ok) return { reject: failure("invalid_args", args.reason, { field: args.path }) };
  const { repoId, checks } = args.value;
  const repo = ctx.record(REPO, repoId);
  if (!repo) return { reject: failure("not_found", "Unknown repository") };
  const seen = new Set<string>();
  for (const [index, check] of checks.entries()) {
    if (seen.has(check.id))
      return { reject: failure("invalid_args", "Duplicate check id", { field: `checks[${index}].id` }) };
    seen.add(check.id);
    if (check.sideEffects === "external")
      return {
        reject: failure("invalid_args", "external checks are not available in Slice 1", {
          field: `checks[${index}].sideEffects`,
        }),
      };
  }
  const mapped = checks.map(({ argv, source }) => ({ command: argv.map(quote).join(" "), source }));
  const defaults = confirmDefaults(repoId, mapped)(ctx);
  if ("reject" in defaults) return defaults;
  return {
    ...defaults,
    records: [
      ...(defaults.records ?? []),
      {
        op: "update",
        kind: REPO,
        id: repoId,
        expectedVersion: repo.version,
        decider: "owner",
        fields: { confirmed: checks },
      },
    ],
  };
};
