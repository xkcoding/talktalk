import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { diffPngBuffers } from "./png-diff.ts";

const APPROVAL_BASELINE_MAX_DIFF_RATIO = 0.01;
const DESIGN_HEROUI_BASELINE_DIR = path.resolve(import.meta.dirname, "../../../design/prototypes/heroui/baseline");
const GALLERY_DIR = path.resolve(import.meta.dirname, "../test-results/diff-gallery-approval");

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

const APPROVAL_BASELINE_STATES = [
  "pending",
  "pending-expanded",
  "sending",
  "sending-slow",
  "allowed_once",
  "allowed_for_task",
  "denied",
  "expired",
  "superseded",
  "delivery_failed",
  "tier3",
  "queued",
  "stale",
] as const;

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

async function attachDesignComparison(page: Page, state: string, variant: Variant, testInfo: TestInfo): Promise<void> {
  if (state !== "pending-expanded" || variant.reduced) return;
  const designFile = path.join(DESIGN_HEROUI_BASELINE_DIR, `pending-expanded-${variant.scheme}.png`);
  if (!existsSync(designFile)) return;
  const designPng = readFileSync(designFile);
  const productPng = await page.screenshot({ animations: "disabled" });
  const diff = diffPngBuffers(productPng, designPng);
  mkdirSync(GALLERY_DIR, { recursive: true });
  const name = `approval-${state}-${variant.suffix}`;
  writeFileSync(path.join(GALLERY_DIR, `${name}-product.png`), productPng);
  writeFileSync(path.join(GALLERY_DIR, `${name}-design.png`), designPng);
  writeFileSync(path.join(GALLERY_DIR, `${name}-diff.png`), diff.diffPng);
  writeFileSync(
    path.join(GALLERY_DIR, `${name}-stats.json`),
    `${JSON.stringify({ name, diffRatio: Number(diff.diffRatio.toFixed(4)), widthA: diff.widthA, heightA: diff.heightA, widthB: diff.widthB, heightB: diff.heightB }, null, 2)}\n`,
  );
  await testInfo.attach(`design-diff-${name}.png`, { body: diff.diffPng, contentType: "image/png" });
}

for (const state of APPROVAL_BASELINE_STATES) {
  for (const variant of VARIANTS) {
    test(`baseline-approval · ${state} · ${variant.suffix}`, async ({ page }, testInfo) => {
      await applyVariant(page, variant);
      const url =
        state === "queued"
          ? `/?demo=approval-queue&theme=${variant.scheme}`
          : `/?demo=approval-states&state=${state}&theme=${variant.scheme}`;
      await page.goto(url);
      await waitForReady(page);
      const container =
        state === "queued" ? page.getByTestId("approval-demo-queue") : page.getByTestId("approval-demo-state");
      await expect(container).toBeVisible();
      await expect(container).toHaveScreenshot(`approval-${state}-${variant.suffix}.png`, {
        animations: "disabled",
        maxDiffPixelRatio: APPROVAL_BASELINE_MAX_DIFF_RATIO,
      });
      await attachDesignComparison(page, state, variant, testInfo);
    });
  }
}

test.afterAll(() => {
  mkdirSync(GALLERY_DIR, { recursive: true });
  const sections = (["light", "dark"] as const)
    .map((scheme) => {
      const name = `approval-pending-expanded-${scheme}`;
      return `<section><h2>${name}</h2><div class="grid"><figure><figcaption>Product</figcaption><img src="${name}-product.png"/></figure><figure><figcaption>Design Baseline</figcaption><img src="${name}-design.png"/></figure><figure><figcaption>Diff</figcaption><img src="${name}-diff.png"/></figure></div></section>`;
    })
    .join("\n");
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>Approval Card Diff Gallery</title><style>body{font-family:-apple-system,sans-serif;margin:24px;background:#f6f4ef;color:#1a1814}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}figure{margin:0}img{width:100%;border:1px solid #e1dcd3}</style></head><body><h1>Approval Card vs HeroUI Design Baseline</h1>${sections}</body></html>\n`;
  writeFileSync(path.join(GALLERY_DIR, "index.html"), html);
});
