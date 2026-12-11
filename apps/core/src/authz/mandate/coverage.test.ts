import { describe, expect, test } from "bun:test";

import { ACTION_KINDS } from "@talktalk/protocol";
import * as fc from "fast-check";

import type { Coverage } from "../../adapters/contract.ts";
import { capabilities, mandate } from "../testing/builders.ts";
import { coverageSummary } from "./coverage.ts";
import { decodeMandate } from "./model.ts";

describe("INV-AUTHZ-008 coverage gaps", () => {
  test("INV-AUTHZ-008: an adapter that does not gate new-file writes records `create` as a gap and the summary lists it", () => {
    const omp = capabilities({
      approvalCoverage: { exec: "gated", write: "gated", delete: "gated", move: "gated", create: "not_gated" },
    });
    const held = mandate({ capabilities: omp });
    expect(held.coverageGaps).toContain("create");
    expect(decodeMandate(held)?.coverageGaps).toContain("create");
    const summary = coverageSummary(held);
    expect(summary.gaps).toContain("create");
    expect(summary.gated).not.toContain("create");
    expect(summary.gated).toEqual(["exec", "write", "delete", "move"]);
  });

  test("INV-AUTHZ-008: a class the adapter does not declare is a gap, never gated", () => {
    const summary = coverageSummary(mandate({ capabilities: capabilities({ approvalCoverage: { exec: "gated" } }) }));
    expect(summary.gated).toEqual(["exec"]);
    expect(summary.gaps).toContain("network");
  });

  test("INV-AUTHZ-008: for any declared coverage, only `gated` classes are shown as gated and every other class is a gap", () => {
    const coverage = fc.dictionary(
      fc.constantFrom(...ACTION_KINDS),
      fc.constantFrom<Coverage>("gated", "not_gated", "unknown"),
    );
    fc.assert(
      fc.property(coverage, (approvalCoverage) => {
        const summary = coverageSummary(mandate({ capabilities: capabilities({ approvalCoverage }) }));
        for (const kind of ACTION_KINDS) {
          const gated = approvalCoverage[kind] === "gated";
          expect(summary.gated.includes(kind)).toBe(gated);
          expect(summary.gaps.includes(kind)).toBe(!gated);
        }
      }),
      { numRuns: 200, seed: 8 },
    );
  });
});
