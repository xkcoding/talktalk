import { expect, test } from "@playwright/test";

test("reduced motion: spinner breathes (opacity only), travel is 0, morph jumps in one write", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/states?motion-preview=1");
  await page.waitForSelector('[data-testid="motion-preview"]');

  const tokens = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return {
      travel: cs.getPropertyValue("--motion-travel").trim(),
      springEnterDuration: cs.getPropertyValue("--spring-enter-duration").trim(),
      motionFast: cs.getPropertyValue("--motion-fast").trim(),
    };
  });
  expect(tokens.travel).toBe("0");
  expect(tokens.springEnterDuration).toBe(tokens.motionFast);

  const spinner = await page.evaluate(() => {
    const glyph = document.querySelector('[data-testid="active-spinner"] .status__glyph');
    if (glyph === null) return null;
    const cs = getComputedStyle(glyph);
    return {
      motion: glyph.getAttribute("data-motion"),
      animationName: cs.animationName,
      transform: cs.transform,
    };
  });
  expect(spinner).not.toBeNull();
  expect(spinner?.motion).toBe("breathe");
  expect(spinner?.animationName).toBe("status-breathe");
  expect(spinner?.transform).toBe("none");

  // Record every `d` attribute write during step.running -> step.done under reduced motion.
  await page.evaluate(() => {
    const pathEl = document.querySelector('[data-testid="transition-sample"] .status__glyph path');
    if (pathEl === null) throw new Error("missing transition glyph path");
    const writes: string[] = [];
    const obs = new MutationObserver(() => {
      writes.push(pathEl.getAttribute("d") ?? "");
    });
    obs.observe(pathEl, { attributes: true, attributeFilter: ["d"] });
    Reflect.set(window, "__dWrites", writes);
    Reflect.set(window, "__dObserver", obs);
  });

  await page.getByTestId("toggle-step").click();
  await page.waitForTimeout(120);

  const stepWrites = await page.evaluate(() => {
    const obs = Reflect.get(window, "__dObserver");
    if (obs instanceof MutationObserver) obs.disconnect();
    const writes = Reflect.get(window, "__dWrites");
    return Array.isArray(writes) ? writes.length : -1;
  });
  expect(stepWrites).toBe(1);

  // Also verify Icon morph jumps in one write under reduced motion.
  await page.evaluate(() => {
    const pathEl = document.querySelector('[data-testid="icon-morph-sample"] .icon path');
    if (pathEl === null) throw new Error("missing icon path");
    const writes: string[] = [];
    const obs = new MutationObserver(() => {
      writes.push(pathEl.getAttribute("d") ?? "");
    });
    obs.observe(pathEl, { attributes: true, attributeFilter: ["d"] });
    Reflect.set(window, "__iconWrites", writes);
    Reflect.set(window, "__iconObserver", obs);
  });

  await page.getByTestId("toggle-icon").click();
  await page.waitForTimeout(120);

  const iconWrites = await page.evaluate(() => {
    const obs = Reflect.get(window, "__iconObserver");
    if (obs instanceof MutationObserver) obs.disconnect();
    const writes = Reflect.get(window, "__iconWrites");
    return Array.isArray(writes) ? writes.length : -1;
  });
  expect(iconWrites).toBe(1);
});

test("full motion: active spinner rotates via status-spin and travel is 1", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/states?motion-preview=1");
  await page.waitForSelector('[data-testid="motion-preview"]');

  const result = await page.evaluate(() => {
    const csRoot = getComputedStyle(document.documentElement);
    const glyph = document.querySelector('[data-testid="active-spinner"] .status__glyph');
    const csGlyph = glyph === null ? null : getComputedStyle(glyph);
    return {
      travel: csRoot.getPropertyValue("--motion-travel").trim(),
      motion: glyph?.getAttribute("data-motion") ?? null,
      animationName: csGlyph?.animationName ?? null,
    };
  });
  expect(result.travel).toBe("1");
  expect(result.motion).toBe("spin");
  expect(result.animationName).toBe("status-spin");
});
