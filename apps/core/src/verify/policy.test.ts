import { test, expect } from "bun:test";

import * as fc from "fast-check";

import { commandPolicy } from "./policy.ts";
test.each([
  "cd apps/core && bun test | tee out.txt",
  "bun test && openspec validate change --strict",
  "echo 'x; curl' ; git diff",
  'echo "$(echo $(tsc))"',
  "b'un' test",
])("local %s", (cmd) => {
  expect(commandPolicy(cmd).status).toBe("runnable");
});
test.each([
  "curl https://sit.invalid",
  "bun test; curl x",
  "git push",
  "npm publish",
  "bun run deploy",
  "echo $(curl x)",
  'echo "$(echo $(unknown))"',
  "bun test || other",
  "foo",
  "$x test",
  "$(echo bun) test",
  "echo `outside`",
  "bun test\nsend",
  "echo $((2))",
  "echo \\",
  "bun test & echo done",
  "git diff --ext-diff",
  "echo 'oops",
])("refuse %s", (command) => {
  expect(commandPolicy(command)).toMatchObject({ command, status: "external_not_run", review: "needs_owner_review" });
});
test("owner classification, explicit denial wins", () => {
  const config = { localPrograms: ["custom", "curl"], externalPrograms: ["tsc"] };
  expect(commandPolicy("custom", config).status).toBe("runnable");
  expect(commandPolicy("curl", config).status).toBe("external_not_run");
  expect(commandPolicy("tsc", config).status).toBe("external_not_run");
});
test("an unknown simple program always stops execution", () => {
  fc.assert(
    fc.property(fc.nat(), fc.constantFrom(" | ", " && ", "; ", " || "), fc.boolean(), (n, op, nested) => {
      const unknown = "unknown" + n;
      const cmd = "bun test" + op + (nested ? 'echo "$(' + unknown + ')"' : unknown) + "; tsc";
      expect(commandPolicy(cmd)).toMatchObject({ status: "external_not_run", reason: "unclassified_program" });
    }),
  );
});
