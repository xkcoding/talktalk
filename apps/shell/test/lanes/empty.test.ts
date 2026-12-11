import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { LanesBoard, LANES_EMPTY_POEM, LANES_EMPTY_SOURCE } from "../../src/lanes/index.ts";
import { StatusNowProvider } from "../../src/status/index.ts";
import { LANES_NOW_MS, makeTaskBoardItem } from "./fixtures.ts";

const VOICE_MD_PATH = path.resolve(import.meta.dir, "../../../../design/system/voice.md");

describe("LanesBoard empty and first-use poem state (voice.md §2)", () => {
  test("matches the exact poem line and attribution from design/system/voice.md §2", () => {
    const voiceMd = readFileSync(VOICE_MD_PATH, "utf8");
    const row = voiceMd.split("\n").find((line) => line.includes("Tasks / dispatch, nothing running (U1)"));
    expect(row).toBeDefined();
    expect(row).toContain(LANES_EMPTY_POEM);
    expect(row).toContain(LANES_EMPTY_SOURCE);

    const firstUseHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => LANES_NOW_MS },
        createElement(LanesBoard, {
          items: [],
          onDispatch: () => undefined,
        }),
      ),
    );

    expect(firstUseHtml).toContain('data-testid="empty-poem"');
    expect(firstUseHtml).toContain(LANES_EMPTY_POEM);
    expect(firstUseHtml).toContain(LANES_EMPTY_SOURCE);
    expect(firstUseHtml).not.toContain('data-testid="lanes-title-capsule"');
    // At most one primary action (派发).
    const primaryMatches = firstUseHtml.match(/button--primary/g) ?? [];
    expect(primaryMatches).toHaveLength(1);
    expect(firstUseHtml).toContain("派发");
  });

  test("empty live state keeps today's ended tasks visible below the poem", () => {
    const endedOnly = [
      makeTaskBoardItem({
        state: "done",
        changeId: "protocol-states-and-wire",
        endedAt: "13:10",
      }),
    ];
    const html = renderToStaticMarkup(
      createElement(StatusNowProvider, { value: () => LANES_NOW_MS }, createElement(LanesBoard, { items: endedOnly })),
    );
    expect(html).toContain(LANES_EMPTY_POEM);
    expect(html).toContain(LANES_EMPTY_SOURCE);
    expect(html).toContain("今天结束");
    expect(html).toContain("protocol-states-and-wire");
  });
});
