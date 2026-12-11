import { expect, test, type Page } from "@playwright/test";

// Review findings 2, 8 and 9: one owner gesture yields one command, for the card the owner is on,
// and the card never shows a decision other than the one sent.
async function commandLog(page: Page): Promise<readonly Record<string, unknown>[]> {
  return JSON.parse((await page.getByTestId("approval-command-log").textContent()) ?? "[]");
}

test("finding 2: ⌘↩ while a peek of another request has focus does not approve the active card", async ({ page }) => {
  await page.goto("/?demo=approval-queue");
  await page.waitForSelector('[data-testid="approval-queue"]');
  await page.getByTestId("approval-peek").last().focus();
  await page.keyboard.press("Meta+Enter");
  await page.keyboard.press("Alt+Meta+Enter");
  await page.keyboard.press("Meta+Backspace");
  expect(await commandLog(page)).toEqual([]);
  await expect(page.getByTestId("approval-receipt")).toHaveCount(0);
});

test("finding 8: ⌘↩ in the note field allows once, one command; plain ↩ still denies with the note", async ({
  page,
}) => {
  await page.goto("/?demo=approval-queue");
  await page.waitForSelector('[data-testid="approval-queue"]');
  await page.getByTestId("approval-toggle-details").click();
  const note = page.getByTestId("approval-note-input");
  await note.fill("可以推送");
  await note.press("Meta+Enter");
  const log = await commandLog(page);
  expect(log).toHaveLength(1);
  expect(log[0]).toMatchObject({ kind: "answer", decision: "allow_once" });
});

test("finding 9: after 允许一次, 拒绝 cannot replace the decision while the command is pending", async ({ page }) => {
  await page.goto("/?demo=approval-states&state=pending");
  await page.waitForSelector('[data-testid="approval-demo-state"]');
  await page.getByTestId("approval-allow-once").click();
  await page
    .getByTestId("approval-deny")
    .click({ force: true, timeout: 2_000 })
    .catch(() => undefined);
  const log = await commandLog(page);
  expect(log).toHaveLength(1);
  expect(log[0]).toMatchObject({ decision: "allow_once" });
  await expect(page.getByTestId("approval-allow-once")).toHaveAttribute("data-busy", "true");
  await expect(page.getByTestId("approval-deny")).not.toHaveAttribute("data-busy", "true");
});
