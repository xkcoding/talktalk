import { expect, test } from "@playwright/test";

const scrollTest = "review-diff virtualizes 5,000-line fixture with bounded DOM nodes and < 50 ms scroll frames";

test(scrollTest, { tag: "@scroll-budget" }, async ({ page }) => {
  await page.goto("/?demo=review-diff&lines=5000");
  const root = page.locator('[data-slot="virtualized-diff"]');
  await expect(root).toBeVisible();
  await expect(root).toHaveAttribute("data-virtualized", "true");
  await expect(root).toHaveAttribute("data-total-lines", "5000");

  const initialRows = await page.locator('[data-slot="diff-line"]').count();
  expect(initialRows).toBeGreaterThan(10);
  expect(initialRows).toBeLessThanOrEqual(60);

  // The lazy route can be visible before WebKit has presented the first layout.
  // Wait for stable geometry once, before any scroll or timing sample.
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const viewportHandle = await root.locator('[data-slot="diff-viewport"]').elementHandle();
  await viewportHandle.waitForElementState("stable");

  const probe = await page.evaluate(async () => {
    const viewport = document.querySelector<HTMLElement>('[data-slot="diff-viewport"]');
    if (viewport === null) throw new Error("missing diff viewport");

    const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const steps = 20;
    const frameDurations: number[] = [];
    const eventWait: number[] = [];
    const distinctRows = new Set(viewport.querySelectorAll('[data-slot="diff-line"]'));
    let maxRowCount = 0;
    let maxNodeCount = 0;

    for (let step = 1; step <= steps; step += 1) {
      const targetTop = Math.round((maxScroll * step) / steps);
      const start = performance.now();
      const committed = new Promise<void>((resolve) => {
        viewport.addEventListener(
          "scroll",
          () => {
            eventWait.push(performance.now() - start);
            const ch = new MessageChannel();
            ch.port1.addEventListener("message", () => resolve(), { once: true });
            ch.port1.start();
            ch.port2.postMessage(null);
          },
          { once: true },
        );
      });
      viewport.scrollTop = targetTop;
      await committed;
      // Force layout/style recalc to include commit cost in the measured frame budget.
      void viewport.getBoundingClientRect();
      const elapsed = performance.now() - start;
      frameDurations.push(elapsed);

      const rendered = viewport.querySelectorAll('[data-slot="diff-line"]');
      for (const row of rendered) distinctRows.add(row);
      const rows = rendered.length;
      const nodes = viewport.querySelectorAll("*").length;
      if (rows > maxRowCount) maxRowCount = rows;
      if (nodes > maxNodeCount) maxNodeCount = nodes;
    }

    const lastVisible = viewport.querySelectorAll<HTMLElement>('[data-slot="diff-line"]');
    const maxLineIndex = Array.from(lastVisible).reduce((acc, el) => {
      const idx = Number(el.dataset["lineIndex"] ?? "0");
      return idx > acc ? idx : acc;
    }, 0);

    return { distinctRows: distinctRows.size, eventWait, frameDurations, maxRowCount, maxNodeCount, maxLineIndex };
  });

  expect(probe.maxRowCount).toBeGreaterThan(10);
  expect(probe.maxRowCount).toBeLessThanOrEqual(60);
  expect(probe.maxNodeCount).toBeLessThan(250);
  expect(probe.maxLineIndex).toBeGreaterThan(4_500);

  const worstFrameMs = Math.max(...probe.frameDurations);
  const worst = probe.frameDurations.indexOf(worstFrameMs);
  console.log(
    `review-diff worst frame ${worstFrameMs} ms (step ${worst + 1}, scroll event after ${probe.eventWait[worst]} ms), ${probe.distinctRows} distinct rows`,
  );
  expect(worstFrameMs).toBeLessThan(50);
  expect(probe.distinctRows).toBeLessThanOrEqual(60);
  const last = root.locator('[data-line-index="4999"]');
  await expect(last).toBeInViewport();
  await expect(last).toContainText('recordEvidenceRow(4999, "step.done", candidateSha);');
});

test("review-diff renders plain list at or below 500 lines", async ({ page }) => {
  await page.goto("/?demo=review-diff&lines=200");
  const root = page.locator('[data-slot="virtualized-diff"]');
  await expect(root).toBeVisible();
  await expect(root).toHaveAttribute("data-virtualized", "false");
  await expect(page.locator('[data-slot="diff-plain"] [data-slot="diff-line"]')).toHaveCount(200);
});
