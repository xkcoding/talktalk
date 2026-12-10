// talktalk project rules for oxlint (jsPlugins, ADR 0003 §2.3). Each message says what to do
// instead. Self-tests: scripts/lint-rules/test/rules.test.ts with fixtures per rule.
import { noForeignDataPaths } from "./rules/no-foreign-data-paths.ts";
import { noJsAnimation } from "./rules/no-js-animation.ts";
import { suppressionReason } from "./rules/suppression-reason.ts";
import { testDeterminism } from "./rules/test-determinism.ts";

export default {
  meta: { name: "talktalk" },
  rules: {
    "no-foreign-data-paths": noForeignDataPaths,
    "no-js-animation": noJsAnimation,
    "suppression-reason": suppressionReason,
    "test-determinism": testDeterminism,
  },
};
