import { expect, test } from "@playwright/test";

test("no-module frame shows first-launch slogan, voice.md poem, attribution, and polite live region", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForSelector("html[data-ready]");

  await expect(page.getByTestId("shell-titlebar")).toContainText("躬行");
  await expect(page.getByTestId("empty-slogan")).toHaveText("书上得来，聊中想透，事上躬行");
  await expect(page.getByTestId("empty-poem-line")).toHaveText("纸上得来终觉浅，绝知此事要躬行。");
  await expect(page.getByTestId("empty-poem-source")).toHaveText("陆游《冬夜读书示子聿》");
  await expect(page.locator('[data-testid="shell-rail"] button')).toHaveCount(0);
  await expect(page.getByTestId("live-region")).toHaveAttribute("aria-live", "polite");
});

test("one-module frame renders rail tile with selected ink bar and switches panes without reload", async ({ page }) => {
  await page.goto("/?demo=one-module");
  await page.waitForSelector('[data-testid="pane-demo-tasks"]');

  const navMarker = await page.evaluate(() => {
    Reflect.set(window, "__noReloadMarker", "alive");
    return "alive";
  });
  expect(navMarker).toBe("alive");

  const tasksTile = page.locator('button[data-module-id="demo-tasks"]');
  const settingsTile = page.locator('button[data-module-id="demo-settings"]');

  await expect(tasksTile).toHaveAttribute("aria-label", "任务");
  await expect(tasksTile).toHaveAttribute("data-selected", "true");
  await expect(tasksTile).toHaveAttribute("aria-current", "page");

  // Controls must meet >= 28 px target size.
  const box = await tasksTile.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(28);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(28);

  // Switch destination without reload.
  await settingsTile.click();
  await expect(page.getByTestId("pane-demo-settings")).toBeVisible();
  await expect(settingsTile).toHaveAttribute("data-selected", "true");
  await expect(tasksTile).toHaveAttribute("data-selected", "false");
  await expect(page.getByTestId("shell-titlebar")).toContainText("设置");

  const stillAlive = await page.evaluate(() => Reflect.get(window, "__noReloadMarker"));
  expect(stillAlive).toBe("alive");
});

test("unknown-icon module registration is refused and logged", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  await page.goto("/?demo=unknown-icon");
  await page.waitForSelector("html[data-ready]");

  await expect(page.locator('button[data-module-id="bad-module"]')).toHaveCount(0);
  await expect(page.getByTestId("empty-poem")).toBeVisible();
  expect(errors.some((e) => e.includes("bad-module"))).toBe(true);
});

test("resize keeps title bar fixed, content never runs under title bar, and status/time never truncate", async ({
  page,
}) => {
  await page.goto("/?demo=one-module");
  await page.waitForSelector('[data-testid="pane-demo-tasks"]');

  for (const viewport of [
    { width: 720, height: 520 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => {
      const pane = document.querySelector('[data-testid="content-pane"]');
      if (pane !== null) pane.scrollTop = 300;
    });

    const metrics = await page.evaluate(() => {
      const titlebar = document.querySelector('[data-testid="shell-titlebar"]');
      const pane = document.querySelector('[data-testid="content-pane"]');
      const statusLabel = document.querySelector(".status__label");
      const timeEl = document.querySelector("time");
      if (!titlebar || !pane || !statusLabel || !timeEl) return null;
      const tb = titlebar.getBoundingClientRect();
      const paneRect = pane.getBoundingClientRect();
      return {
        titleTop: tb.top,
        titleBottom: tb.bottom,
        paneTop: paneRect.top,
        statusOverflow: statusLabel.scrollWidth > statusLabel.clientWidth + 1,
        timeOverflow: timeEl.scrollWidth > timeEl.clientWidth + 1,
      };
    });

    expect(metrics).not.toBeNull();
    expect(metrics?.titleTop).toBe(0);
    expect(metrics?.paneTop ?? 0).toBeGreaterThanOrEqual(metrics?.titleBottom ?? 999);
    expect(metrics?.statusOverflow).toBe(false);
    expect(metrics?.timeOverflow).toBe(false);
  }
});
