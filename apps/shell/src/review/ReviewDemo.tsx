import { useMemo } from "react";

import { VirtualizedDiff, type DiffFileSummary, type DiffLine } from "./VirtualizedDiff.tsx";

function buildFixtureLines(count: number): readonly DiffLine[] {
  const rows: DiffLine[] = [];
  for (let i = 0; i < count; i += 1) {
    if (i % 100 === 0) {
      rows.push({
        index: i,
        kind: "hunk",
        text: `@@ -${i + 1},20 +${i + 1},24 @@ apps/core/src/app/approval/delivery.ts`,
      });
    } else if (i % 7 === 0) {
      rows.push({
        index: i,
        newLine: i + 1,
        kind: "add",
        text: `  const verifiedStep_${i} = validateCandidateBinding(candidateSha, itemIds);`,
      });
    } else if (i % 11 === 0) {
      rows.push({
        index: i,
        oldLine: i + 1,
        kind: "del",
        text: `  const legacyStep_${i} = acceptWithoutBinding(taskId);`,
      });
    } else {
      rows.push({
        index: i,
        oldLine: i + 1,
        newLine: i + 1,
        kind: "context",
        text: `  recordEvidenceRow(${i}, "step.done", candidateSha);`,
      });
    }
  }
  return rows;
}

const DEMO_FILES: readonly DiffFileSummary[] = [
  { path: "apps/core/src/app/approval/delivery.test.ts", added: 318, removed: 142 },
  { path: "apps/shell/src/review/ReviewScreen.tsx", added: 221, removed: 44 },
  { path: "apps/shell/src/review/VirtualizedDiff.tsx", added: 175, removed: 12 },
];

export interface ReviewDemoProps {
  readonly mode: string;
}

export function ReviewDemo({ mode }: ReviewDemoProps) {
  const params = new URLSearchParams(window.location.search);
  const lineCountParam = Number(params.get("lines"));
  const lineCount = Number.isFinite(lineCountParam) && lineCountParam > 0 ? lineCountParam : 5_000;

  const lines = useMemo(() => buildFixtureLines(lineCount), [lineCount]);

  if (mode === "review-diff") {
    return (
      <main className="bg-background text-foreground min-h-screen p-6">
        <div className="mx-auto flex max-w-4xl flex-col gap-4">
          <h1 className="text-title text-foreground m-0">验收差异预览</h1>
          <VirtualizedDiff lines={lines} files={DEMO_FILES} viewportHeight={440} />
        </div>
      </main>
    );
  }

  return null;
}
