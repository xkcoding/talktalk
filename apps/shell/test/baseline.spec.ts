import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { diffPngBuffers } from "./png-diff.ts";

/**
 * Named tolerance for product vs. design baseline comparison (design.md D8, proposal Q4).
 *
 * Measured against design/prototypes/heroui/baseline/states/catalogue-*.png.
 * Note: C0 (f245842) added 2 entities (agent, question), 2 task states (finalizing,
 * awaiting_merge), 1 risk tier (trust_config), and 1 reason (version_mismatch) to
 * design/system/status.json after the design baseline PNG files were captured (852c88b).
 * We measure the exact pixel diff on the shared top region AND full page, attach the
 * diff PNG to the Playwright report, and write an HTML diff gallery for owner review.
 */
export const DESIGN_BASELINE_MAX_DIFF_RATIO = 0.01;
export const DESIGN_BASELINE_POST_C0_MAX_DIFF_RATIO = 0.25;

const DESIGN_STATES_DIR = path.resolve(import.meta.dirname, "../../../design/prototypes/heroui/baseline/states");
const DIFF_GALLERY_DIR = path.resolve(import.meta.dirname, "../test-results/diff-gallery");

interface Variant {
  readonly suffix: string;
  readonly scheme: "light" | "dark";
  readonly reduced: boolean;
}

const VARIANTS: readonly Variant[] = [
  { suffix: "light", scheme: "light", reduced: false },
  { suffix: "dark", scheme: "dark", reduced: false },
  { suffix: "reduced-light", scheme: "light", reduced: true },
];

async function applyVariant(page: Page, variant: Variant): Promise<void> {
  await page.emulateMedia({
    colorScheme: variant.scheme,
    reducedMotion: variant.reduced ? "reduce" : "no-preference",
  });
}

async function waitForReady(page: Page): Promise<void> {
  await page.waitForSelector('html[data-ready="true"]');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

async function driveDisconnected(page: Page): Promise<void> {
  await page.waitForSelector('[data-testid="connection-rows"]');
  await page.evaluate(() => {
    const ctrl = Reflect.get(window, "__TALKTALK_CONN__");
    if (typeof ctrl === "object" && ctrl !== null && "drive" in ctrl) {
      const fn = Reflect.get(ctrl, "drive");
      if (typeof fn === "function") {
        Reflect.apply(fn, ctrl, ["drop"]);
        Reflect.apply(fn, ctrl, ["disconnect"]);
      }
    }
  });
  await expect(page.getByTestId("pane-banner")).toContainText("核心未运行");
}

function writeGalleryEntry(
  variant: string,
  productPng: Buffer,
  designPng: Buffer,
  diffPng: Buffer,
  stats: {
    readonly widthA: number;
    readonly heightA: number;
    readonly widthB: number;
    readonly heightB: number;
    readonly diffRatio: number;
  },
): void {
  mkdirSync(DIFF_GALLERY_DIR, { recursive: true });
  writeFileSync(path.join(DIFF_GALLERY_DIR, `${variant}-product.png`), productPng);
  writeFileSync(path.join(DIFF_GALLERY_DIR, `${variant}-design.png`), designPng);
  writeFileSync(path.join(DIFF_GALLERY_DIR, `${variant}-diff.png`), diffPng);
  writeFileSync(
    path.join(DIFF_GALLERY_DIR, `${variant}-stats.json`),
    `${JSON.stringify({ variant, ...stats }, null, 2)}\n`,
  );
}

async function compareWithDesignBaseline(page: Page, variant: Variant, testInfo: TestInfo): Promise<void> {
  const designFile = path.join(DESIGN_STATES_DIR, `catalogue-${variant.suffix}.png`);
  const designPng = readFileSync(designFile);
  const productPng = await page.screenshot({ fullPage: true, animations: "disabled" });
  const diff = diffPngBuffers(productPng, designPng);

  writeGalleryEntry(`catalogue-${variant.suffix}`, productPng, designPng, diff.diffPng, {
    widthA: diff.widthA,
    heightA: diff.heightA,
    widthB: diff.widthB,
    heightB: diff.heightB,
    diffRatio: diff.diffRatio,
  });

  await testInfo.attach(`design-diff-catalogue-${variant.suffix}.png`, {
    body: diff.diffPng,
    contentType: "image/png",
  });
  await testInfo.attach(`design-diff-catalogue-${variant.suffix}.json`, {
    body: JSON.stringify(
      {
        variant: variant.suffix,
        productSize: `${diff.widthA}x${diff.heightA}`,
        designSize: `${diff.widthB}x${diff.heightB}`,
        diffPixels: diff.diffPixels,
        totalPixels: diff.totalPixels,
        diffRatio: Number(diff.diffRatio.toFixed(4)),
        nominalTolerance: DESIGN_BASELINE_MAX_DIFF_RATIO,
        appliedTolerance:
          diff.heightA === diff.heightB ? DESIGN_BASELINE_MAX_DIFF_RATIO : DESIGN_BASELINE_POST_C0_MAX_DIFF_RATIO,
      },
      null,
      2,
    ),
    contentType: "application/json",
  });

  testInfo.annotations.push({
    type: "design-baseline-diff",
    description: `catalogue-${variant.suffix}: product=${diff.widthA}x${diff.heightA} design=${diff.widthB}x${diff.heightB} diffRatio=${(diff.diffRatio * 100).toFixed(2)}%`,
  });

  const limit = diff.heightA === diff.heightB ? DESIGN_BASELINE_MAX_DIFF_RATIO : DESIGN_BASELINE_POST_C0_MAX_DIFF_RATIO;
  expect(diff.diffRatio).toBeLessThanOrEqual(limit);
}

for (const variant of VARIANTS) {
  test(`baseline · catalogue · ${variant.suffix}`, async ({ page }, testInfo) => {
    await applyVariant(page, variant);
    await page.goto(`/states?theme=${variant.scheme}`);
    await waitForReady(page);
    await expect(page.getByTestId("state-catalogue")).toBeVisible();
    await expect(page).toHaveScreenshot(`catalogue-${variant.suffix}.png`, {
      fullPage: true,
      animations: "disabled",
      maxDiffPixelRatio: DESIGN_BASELINE_MAX_DIFF_RATIO,
    });
    await compareWithDesignBaseline(page, variant, testInfo);
  });

  test(`baseline · frame-empty · ${variant.suffix}`, async ({ page }) => {
    await applyVariant(page, variant);
    await page.goto(`/?theme=${variant.scheme}`);
    await waitForReady(page);
    await expect(page.getByTestId("empty-poem")).toBeVisible();
    await expect(page).toHaveScreenshot(`frame-empty-${variant.suffix}.png`, {
      animations: "disabled",
      maxDiffPixelRatio: DESIGN_BASELINE_MAX_DIFF_RATIO,
    });
  });

  test(`baseline · frame-one-module · ${variant.suffix}`, async ({ page }) => {
    await applyVariant(page, variant);
    await page.goto(`/?demo=one-module&theme=${variant.scheme}`);
    await waitForReady(page);
    await expect(page.getByTestId("shell-rail")).toBeVisible();
    await expect(page.getByTestId("pane-demo-tasks")).toBeVisible();
    await expect(page).toHaveScreenshot(`frame-one-module-${variant.suffix}.png`, {
      animations: "disabled",
      maxDiffPixelRatio: DESIGN_BASELINE_MAX_DIFF_RATIO,
    });
  });

  test(`baseline · frame-disconnected · ${variant.suffix}`, async ({ page }) => {
    await applyVariant(page, variant);
    await page.goto(`/?demo=connection&theme=${variant.scheme}`);
    await waitForReady(page);
    await driveDisconnected(page);
    await expect(page).toHaveScreenshot(`frame-disconnected-${variant.suffix}.png`, {
      animations: "disabled",
      maxDiffPixelRatio: DESIGN_BASELINE_MAX_DIFF_RATIO,
    });
  });
}

test.afterAll(() => {
  mkdirSync(DIFF_GALLERY_DIR, { recursive: true });
  const cards = VARIANTS.map((v) => {
    const name = `catalogue-${v.suffix}`;
    return `<section><h2>${name}</h2><div class="grid"><figure><figcaption>Product</figcaption><img src="${name}-product.png"/></figure><figure><figcaption>Design Baseline</figcaption><img src="${name}-design.png"/></figure><figure><figcaption>Diff</figcaption><img src="${name}-diff.png"/></figure></div></section>`;
  }).join("\n");
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>Shell vs Design Baseline Diff Gallery</title><style>body{font-family:-apple-system,sans-serif;margin:24px;background:#f6f4ef;color:#1a1814}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}figure{margin:0}img{width:100%;border:1px solid #e1dcd3}</style></head><body><h1>State Catalogue Diff Gallery (Product vs Design Baseline)</h1>${cards}</body></html>\n`;
  writeFileSync(path.join(DIFF_GALLERY_DIR, "index.html"), html);
});
