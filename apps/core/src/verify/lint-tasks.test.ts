import { test, expect } from "bun:test";

import { coverage } from "./cli/lint-tasks.ts";
test("R5 legacy prose remains excluded from automatic verification", () => {
  const data = coverage(
    [
      "Verify: `bun test`",
      "manual: read",
      "verify with `bun test a.ts`",
      "`manual:` inspect",
      "implement `bun test`",
      "manual:",
      "verify with `path`",
    ]
      .map((text, i) => "- [ ] " + i + " " + text)
      .join("\n"),
  );
  expect(data).toEqual({
    total: 7,
    covered: 4,
    missing: [5, 6, 7],
    legacy: 2,
    counts: { manual: 2, executable: 1, unmarked: 4 },
  });
});
