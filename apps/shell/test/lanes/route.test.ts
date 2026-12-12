import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { newId, type EntityId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { createVisibleSubjectsRegistry } from "../../src/app/visible-subjects.ts";
import {
  NeedsYou,
  NEEDS_YOU_EMPTY_POEM,
  NEEDS_YOU_EMPTY_SOURCE,
  routeFor,
  SLICE1_ATTENTION_KINDS,
  visibleSubjectsForAttention,
  type AttentionProjectionRow,
  type WorkSurfaceRoute,
} from "../../src/lanes/index.ts";
import { labelOf, StatusNowProvider } from "../../src/status/index.ts";
import { LANES_NOW_ISO, LANES_NOW_MS } from "./fixtures.ts";

const originalTz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeAll(() => {
  process.env["TZ"] = "UTC";
});
afterAll(() => {
  process.env["TZ"] = originalTz;
});

let attnSeq = 1;
function idSource() {
  const n = attnSeq;
  attnSeq += 1;
  return { next: () => `01ARZ3NDEKTSV4RRFFQ73R${String(n).padStart(4, "0")}` };
}

function makeAttention(
  kind: (typeof SLICE1_ATTENTION_KINDS)[number],
  state: AttentionProjectionRow["state"] = "open",
): AttentionProjectionRow {
  const taskId = newId("task", idSource());
  const attemptId = newId("attempt", idSource());
  const credId = newId("cred", idSource());
  const subjectEntity: EntityId =
    kind === "approval" ? "approval" : kind === "question" ? "question" : kind === "credential" ? "credential" : "task";
  const subjectId =
    kind === "approval"
      ? newId("approval", idSource())
      : kind === "question"
        ? newId("question", idSource())
        : kind === "credential"
          ? credId
          : taskId;

  const origin =
    kind === "credential"
      ? { credentialId: credId }
      : {
          taskId,
          attemptId,
          generation: 1,
          ...(kind === "approval" ? { requestKey: "lane_01ARZ3NDEKTSV4RRFFQ73R0001/1/req-1" as const } : {}),
        };

  return {
    entity: "attention",
    id: newId("attention", idSource()),
    version: 1,
    asOf: LANES_NOW_ISO,
    kind,
    origin,
    subject: { entity: subjectEntity, id: subjectId },
    question: `需要处理的项目（${kind}）`,
    options: [],
    dedupeKey: `dedupe-${kind}-${attnSeq}`,
    state,
    since: "2026-12-10T14:25:00.000Z",
  };
}

describe("INV-SURFACE-006 NeedsYou routing, core count, visible items, and notification open", () => {
  test.each<readonly [(typeof SLICE1_ATTENTION_KINDS)[number], WorkSurfaceRoute["surface"]]>([
    ["approval", "lane-detail"],
    ["question", "lane-detail"],
    ["blocked", "lane-detail"],
    ["review", "review"],
    ["merge", "merge"],
    ["unknown_outcome", "outcome-unknown"],
    ["credential", "settings-credentials"],
  ])("INV-SURFACE-006: attention kind %s routes to %s with an in-app action path", (kind, expectedSurface) => {
    const item = makeAttention(kind);
    const route = routeFor(item);
    expect(route.surface).toBe(expectedSurface);
    expect(route.focusAttentionId).toBe(item.id);
    expect(route.superseded).toBe(false);

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => LANES_NOW_MS },
        createElement(NeedsYou, {
          items: [item],
          coreCount: 1,
          onOpenRoute: () => undefined,
        }),
      ),
    );
    expect(html).toContain(`data-attention-kind="${kind}"`);
    expect(html).toContain(`data-testid="needs-action-${item.id}"`);
  });

  test("INV-SURFACE-006: covers all 7 attention kinds and routes superseded items to their superseded state", () => {
    expect(SLICE1_ATTENTION_KINDS).toHaveLength(7);

    const supersededItem = makeAttention("approval", "superseded");
    const route = routeFor(supersededItem);
    expect(route.surface).toBe("lane-detail");
    expect(route.superseded).toBe(true);

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => LANES_NOW_MS },
        createElement(NeedsYou, {
          items: [supersededItem],
          coreCount: 0,
          onOpenRoute: () => undefined,
        }),
      ),
    );
    expect(html).toContain(labelOf("approval.superseded"));
    expect(html).not.toContain(`data-testid="needs-action-${supersededItem.id}"`);
  });

  test("displays core's authoritative needs-you count (3) even when shell holds only 2 rows, and registers visible subjects", () => {
    const items = [makeAttention("approval"), makeAttention("review")];
    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => LANES_NOW_MS },
        createElement(NeedsYou, {
          items,
          coreCount: 3,
          onOpenRoute: () => undefined,
        }),
      ),
    );
    expect(html).toContain('data-testid="needs-you-core-count"');
    expect(html).toContain("3 项");
    expect(html).toContain(">3<");

    // Visible subjects registered with C4's registerVisibleItems for core notification suppression.
    const registry = createVisibleSubjectsRegistry(true);
    const release = registry.registerVisibleItems(visibleSubjectsForAttention(items));
    expect(registry.getSnapshot().visible.length).toBeGreaterThanOrEqual(2);
    release();
    expect(registry.getSnapshot().visible).toEqual([]);
  });

  test("shows voice.md poem when needs-you is empty", () => {
    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => LANES_NOW_MS },
        createElement(NeedsYou, {
          items: [],
          coreCount: 0,
          onOpenRoute: () => undefined,
        }),
      ),
    );
    expect(html).toContain(NEEDS_YOU_EMPTY_POEM);
    expect(html).toContain(NEEDS_YOU_EMPTY_SOURCE);
  });
});
