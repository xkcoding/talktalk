import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { WORK_SURFACES, WORK_SURFACE_VARIANTS, baselineFileName } from "../src/review/work-surface-states.ts";

// Task 7.1: every surface declares each state of its D1 spec (drawn, or deferred with a reason),
// and every drawn state has a committed baseline in light, dark and reduced motion.
const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const BASELINE_DIR = path.join(import.meta.dirname, "baseline");

/** The first-column `?state=` ids of the spec's `## States` table. */
function specStates(surface: string): readonly string[] {
  const spec = readFileSync(path.join(REPO_ROOT, "design/screens", surface, "spec.md"), "utf8");
  const section = /^## States\n([\s\S]*?)(?=^## )/m.exec(spec)?.[1] ?? "";
  return [...section.matchAll(/^\|\s*`([^`]+)`/gm)].map((m) => m[1] ?? "").filter((id) => id !== "?state=");
}

describe("work-surface states follow the D1 screen specs", () => {
  for (const entry of WORK_SURFACES) {
    test(`${entry.surface}: every spec state is drawn or deferred with a reason`, () => {
      const fromSpec = specStates(entry.surface);
      expect(fromSpec.length).toBeGreaterThan(0);

      const drawn: readonly { id: string; specState?: string; extra?: string }[] = entry.states;
      const ids = drawn.map((s) => s.id);
      expect(new Set(ids).size).toBe(ids.length);

      const covered = drawn.filter((s) => s.extra === undefined).map((s) => s.specState ?? s.id);
      const deferred = entry.deferred.map((d) => d.specState);
      expect([...covered, ...deferred].toSorted()).toEqual([...fromSpec].toSorted());

      for (const d of entry.deferred) expect(d.reason.length).toBeGreaterThan(20);
      for (const s of drawn) {
        if (s.extra !== undefined) {
          expect(fromSpec).not.toContain(s.id);
          expect(s.extra.length).toBeGreaterThan(0);
        }
      }
    });

    test(`${entry.surface}: every drawn state has light, dark and reduced-motion baselines`, () => {
      const missing = entry.states.flatMap(({ id }) =>
        WORK_SURFACE_VARIANTS.map((v) => baselineFileName(entry.baselinePrefix, id, v.suffix)).filter(
          (file) => !existsSync(path.join(BASELINE_DIR, file)),
        ),
      );
      expect(missing).toEqual([]);
    });
  }

  test("the baseline file name matches what Playwright writes for underscored states", () => {
    expect(baselineFileName("approval", "allowed_once", "reduced-light")).toBe(
      "approval-allowed-once-reduced-light.png",
    );
  });
});
