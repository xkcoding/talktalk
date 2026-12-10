// Acceptance metrics of change core-store-outbox (spec "Acceptance metrics"; acceptance-slice1.md §3,
// C1 rows): runs the fault-injection, crash and generated-sequence suites, prints every count next
// to its target, and fails on any miss. Targets are counts and rates, never time (AGENTS.md R7).
import { expect, test } from "bun:test";

import { acceptanceLines, formatLines } from "./testing/metrics.ts";

test("INV-STORE-001 INV-STORE-006 INV-STORE-007 INV-OUTBOX-002 INV-OUTBOX-003 INV-OUTBOX-004: every acceptance count meets its target", async () => {
  const lines = await acceptanceLines();
  console.log(`core-store-outbox acceptance metrics\n${formatLines(lines)}`);
  expect(
    lines.filter((entry) => !entry.ok).map((entry) => `${entry.metric}: ${entry.count} (target ${entry.target})`),
  ).toEqual([]);
  expect(lines).toHaveLength(15);
}, 300_000);
