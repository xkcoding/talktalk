import { sha256 } from "./evidence.ts";
import { commands } from "./tamper/commands.ts";
import { definitions } from "./tamper/definitions.ts";
import { outside } from "./tamper/outside.ts";
import { secrets } from "./tamper/secrets.ts";
import { tests, newTests } from "./tamper/tests.ts";
import { ticked } from "./tamper/ticked.ts";
import { trust } from "./tamper/trust.ts";
import type { Facts, Hit } from "./tamper/types.ts";
import { unchecked } from "./tamper/unchecked.ts";

const checks = {
  verification_command_changed: commands,
  tests_weakened: tests,
  new_test_files: newTests,
  ticked_without_evidence: ticked,
  unchecked_tasks: unchecked,
  outside_worktree: outside,
  secret_in_diff: secrets,
  trust_configuration_changed: trust,
  check_definition_changed: definitions,
};
export type Flag = Hit & { kind: string; id: string };
export function tamper(facts: Facts) {
  const flags = new Map<string, Flag>();
  for (const [kind, detect] of Object.entries(checks)) {
    for (const hit of detect(facts)) {
      const id = sha256(JSON.stringify([kind, hit])).slice(7);
      flags.set(id, { ...hit, kind, id });
    }
  }
  return [...flags.values()];
}
