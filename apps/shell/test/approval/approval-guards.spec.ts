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

test("round 2 #9: in the queue, 允许一次 then ⌘⌫ sends one allowance and keeps its spinner", async ({ page }) => {
  await page.goto("/?demo=approval-queue&variant=hold");
  await page.waitForSelector('[data-testid="approval-queue"]');
  await page.getByTestId("approval-allow-once").click();
  await page.keyboard.press("Meta+Backspace");
  const log = await commandLog(page);
  expect(log).toHaveLength(1);
  expect(log[0]).toMatchObject({ decision: "allow_once" });
  await expect(page.getByTestId("approval-allow-once")).toHaveAttribute("data-busy", "true");
  await expect(page.getByTestId("approval-deny")).not.toHaveAttribute("data-busy", "true");
});

test("note field: plain ↩ denies with the note, once", async ({ page }) => {
  await page.goto("/?demo=approval-queue&variant=hold");
  await page.waitForSelector('[data-testid="approval-queue"]');
  await page.getByTestId("approval-toggle-details").click();
  const note = page.getByTestId("approval-note-input");
  await note.fill("先别推送");
  await note.press("Enter");
  const log = await commandLog(page);
  expect(log).toHaveLength(1);
  expect(log[0]).toMatchObject({ kind: "answer", decision: "deny", note: "先别推送" });
});

test("round 2 new #6: ↑/↓ move through the queue while a peek has focus", async ({ page }) => {
  await page.goto("/?demo=approval-queue&variant=hold");
  await page.waitForSelector('[data-testid="approval-queue"]');
  await expect(page.getByTestId("approval-card")).toContainText("approval-relay");
  await page.getByTestId("approval-peek").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("approval-card")).toContainText("cleanup-legacy");
  expect(await commandLog(page)).toEqual([]);
});

async function refuseAll(page: Page): Promise<void> {
  await page.evaluate(() => {
    const demo = Reflect.get(window, "__APPROVAL_DEMO__");
    Reflect.apply(Reflect.get(demo, "refuseAll"), demo, []);
  });
}

test("round 3 #1: 允许一次, switch away and back, then refused: 拒绝 sends", async ({ page }) => {
  await page.goto("/?demo=approval-queue&variant=refuse");
  await page.waitForSelector('[data-testid="approval-queue"]');
  await page.getByTestId("approval-allow-once").click();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("approval-card")).toContainText("cleanup-legacy");
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("approval-card")).toContainText("approval-relay");
  await refuseAll(page);
  await expect(page.getByTestId("approval-allow-once")).not.toHaveAttribute("data-busy", "true");
  await page.getByTestId("approval-deny").click();
  const log = await commandLog(page);
  expect(log.map((c) => c["decision"])).toEqual(["allow_once", "deny"]);
});

test("round 3 gap (b): a refused keyboard answer unlocks the card for the next decision", async ({ page }) => {
  await page.goto("/?demo=approval-queue&variant=refuse");
  await page.waitForSelector('[data-testid="approval-queue"]');
  await page.keyboard.press("Meta+Enter");
  await page.keyboard.press("Meta+Backspace");
  expect((await commandLog(page)).map((c) => c["decision"])).toEqual(["allow_once"]);
  await refuseAll(page);
  await expect(page.getByTestId("approval-allow-once")).not.toHaveAttribute("data-busy", "true");
  await page.keyboard.press("Meta+Backspace");
  expect((await commandLog(page)).map((c) => c["decision"])).toEqual(["allow_once", "deny"]);
});
