import { expect, test } from "bun:test";

import { isRatchetSource } from "./metrics.ts";

test.each([
  ["apps/core/src/adapters/codex/generated/v2/index.ts", false],
  ["apps/core/src/adapters/codex/transport.ts", true],
  ["apps/core/src/adapters/codex/generated-old/index.ts", true],
  ["apps/core/src/other/generated/index.ts", true],
  ["packages/protocol/src/index.ts", true],
  ["apps/core/src/adapters/codex/fixtures/sample.ts", false],
] as const)("ratchet source boundary for %s", (file, included) => {
  expect(isRatchetSource(file)).toBe(included);
});
