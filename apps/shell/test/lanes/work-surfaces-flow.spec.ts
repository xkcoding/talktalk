import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

// Task 8.1: C14's destinations registered through C4's module registry, driven over the Tauri IPC
// shim (same shape as C4's mockIPC channel fake) by recorded transcripts of a dispatch, an approval
// and an acceptance. `core` lines are emitted to the shell; each `client` line must match a frame
// the shell actually sent (ids it generates are mapped, everything else compared); `owner` lines are
// what the owner does or sees in between.
type Frame = Record<string, unknown>;
type OwnerStep = {
  readonly open?: string;
  /** A key press on whatever has focus. */
  readonly press?: string;
  readonly click?: {
    readonly testId?: string;
    readonly role?: "button" | "checkbox" | "tab";
    readonly name?: string;
    /** Press even when disabled (the step then proves the press sends nothing). */
    readonly force?: boolean;
  };
  readonly fill?: { readonly field: string; readonly value: string };
  readonly expect?: {
    readonly text?: string;
    readonly status?: string;
    readonly row?: string;
    readonly testId?: string;
    readonly noTestId?: string;
    readonly noText?: string;
    readonly focused?: string;
    readonly attr?: readonly [string, string];
    readonly field?: string;
    readonly value?: string;
  };
};
type Entry =
  | { readonly dir: "core" | "client"; readonly frame: Frame }
  | { readonly dir: "bridge"; readonly state: "connected" | "reconnecting" | "disconnected" }
  | ({ readonly dir: "owner" } & OwnerStep);

function load(name: string): Entry[] {
  return readFileSync(path.join(import.meta.dirname, "transcripts", name), "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line): Entry => JSON.parse(line));
}

/** Replace every placeholder id the transcript uses for a client-generated id with the real one. */
function mapIds<T>(value: T, ids: ReadonlyMap<string, string>): T {
  return JSON.parse(JSON.stringify(value), (_key, v: unknown) =>
    typeof v === "string" && ids.has(v) ? ids.get(v) : v,
  );
}

async function installShim(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (msg: unknown) => void>();
    let nextId = 1;
    let channelId: number | null = null;
    let index = 0;
    const sent: unknown[] = [];
    Reflect.set(window, "__TAURI_INTERNALS__", {
      transformCallback(cb: (msg: unknown) => void) {
        const id = nextId++;
        callbacks.set(id, cb);
        return id;
      },
      unregisterCallback(id: number) {
        callbacks.delete(id);
      },
      invoke(cmd: string, args?: Record<string, unknown>) {
        if (cmd === "channel_connect") {
          const onEvent = args?.["onEvent"];
          const id = typeof onEvent === "object" && onEvent !== null ? Reflect.get(onEvent, "id") : null;
          if (typeof id === "number") channelId = id;
          return Promise.resolve(null);
        }
        if (cmd === "channel_subscribe" || cmd === "channel_command") sent.push(args?.["frame"]);
        if (cmd === "channel_close") channelId = null;
        return Promise.resolve(null);
      },
    });
    Reflect.set(window, "__FLOW__", {
      sent: () => sent,
      emit: (message: unknown) => {
        const cb = channelId === null ? undefined : callbacks.get(channelId);
        if (cb === undefined) throw new Error("channel_connect was not called");
        cb({ index: index++, message });
      },
    });
  });
}

async function emit(page: Page, message: unknown): Promise<void> {
  await page.evaluate((m) => {
    const flow = Reflect.get(window, "__FLOW__");
    Reflect.apply(Reflect.get(flow, "emit"), flow, [m]);
  }, message);
}

async function sentFrames(page: Page): Promise<Frame[]> {
  return page.evaluate(() => {
    const flow = Reflect.get(window, "__FLOW__");
    return JSON.parse(JSON.stringify(Reflect.apply(Reflect.get(flow, "sent"), flow, [])));
  });
}

function sameRequest(actual: Frame, expected: Frame): boolean {
  if (actual["type"] !== expected["type"]) return false;
  if (expected["type"] === "command") return actual["name"] === expected["name"];
  if (expected["type"] === "subscribe") return JSON.stringify(actual["topics"]) === JSON.stringify(expected["topics"]);
  return true;
}

async function runOwnerStep(page: Page, step: OwnerStep): Promise<void> {
  if (step.open !== undefined) {
    await page.locator(`.shell-rail__tile[aria-label="${step.open}"]`).click();
  }
  if (step.press !== undefined) await page.keyboard.press(step.press);
  if (step.click !== undefined) {
    const { testId, role, name } = step.click;
    if (testId !== undefined) {
      await page.getByTestId(testId).click(step.click.force === true ? { force: true } : {});
    } else if (role === "tab") {
      await page.getByRole("tab", { name: name ?? "", exact: true }).click();
    } else if (role === "checkbox") {
      // react-aria keeps the input visually hidden; the owner clicks its label.
      const box = page.getByRole("checkbox", { name: name ?? "", exact: true });
      await page.locator("label").filter({ has: box }).click();
      await expect(box).toBeChecked();
    } else {
      // Button names carry the key hint after the word (允许一次 ⌘ ↵); match the word.
      const escaped = (name ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      await page
        .getByRole("button", { name: new RegExp(`^${escaped}`) })
        .click(step.click.force === true ? { force: true } : {});
    }
  }
  if (step.fill !== undefined) {
    await page.getByLabel(step.fill.field, { exact: true }).fill(step.fill.value);
  }
  const e = step.expect;
  if (e === undefined) return;
  if (e.field !== undefined) await expect(page.getByLabel(e.field, { exact: true })).toHaveValue(e.value ?? "");
  if (e.text !== undefined) await expect(page.getByText(e.text)).toBeVisible();
  if (e.noTestId !== undefined) await expect(page.getByTestId(e.noTestId)).toHaveCount(0);
  if (e.noText !== undefined) await expect(page.getByText(e.noText)).toHaveCount(0);
  if (e.focused !== undefined) await expect(page.getByTestId(e.focused)).toBeFocused();
  if (e.status !== undefined) {
    const scope = e.row !== undefined ? page.getByTestId("lanes-row").filter({ hasText: e.row }) : page;
    await expect(scope.locator(`[data-status="${e.status}"]`).first()).toBeVisible();
  }
  if (e.testId !== undefined && e.attr === undefined) await expect(page.getByTestId(e.testId)).toBeVisible();
  if (e.testId !== undefined && e.attr !== undefined) {
    await expect(page.getByTestId(e.testId)).toHaveAttribute(e.attr[0], e.attr[1]);
  }
}

async function replay(page: Page, name: string): Promise<void> {
  const ids = new Map<string, string>();
  let consumed = 0;
  for (const entry of load(name)) {
    if (entry.dir === "bridge") {
      // The Tauri host reports the core connection changing (reconnecting, disconnected, back).
      await emit(page, { kind: "state", state: entry.state });
      continue;
    }
    if (entry.dir === "owner") {
      await runOwnerStep(page, entry);
      continue;
    }
    if (entry.dir === "core") {
      if (entry.frame["type"] === "welcome") await emit(page, { kind: "state", state: "connected" });
      await emit(page, { kind: "frame", frame: mapIds(entry.frame, ids) });
      continue;
    }
    const expected = entry.frame;
    const findMatch = async (): Promise<number> =>
      (await sentFrames(page)).findIndex((f, i) => i >= consumed && sameRequest(f, expected));
    await expect.poll(findMatch, `${name}: the shell sends ${JSON.stringify(expected)}`).toBeGreaterThanOrEqual(0);
    const at = await findMatch();
    const frame = (await sentFrames(page))[at] ?? {};
    // Nothing but unsubscribes may come between the previous request and this one.
    const skipped = (await sentFrames(page)).slice(consumed, at).filter((f) => f["type"] !== "unsubscribe");
    expect(skipped).toEqual([]);
    consumed = at + 1;
    const idKey = expected["type"] === "command" ? "commandId" : "subscriptionId";
    ids.set(String(expected[idKey]), String(frame[idKey]));
    expect(frame).toEqual(mapIds(expected, ids));
  }
  // Every command the shell sent is one the transcript expects: no duplicates, no extras.
  const commands = (await sentFrames(page)).filter((f) => f["type"] === "command");
  const expectedCommands = load(name).filter((e) => e.dir === "client" && e.frame["type"] === "command");
  expect(commands.length).toBe(expectedCommands.length);
}

for (const transcript of [
  "dispatch.ndjson",
  "approval.ndjson",
  "acceptance.ndjson",
  "template-reconcile.ndjson",
  "settings-rejections.ndjson",
  "live-views.ndjson",
  "review-dialogs.ndjson",
  "unknown-outcome.ndjson",
  "credential-lost-ack.ndjson",
  "template-save-edit.ndjson",
]) {
  test(`work-surfaces-flow · ${transcript}`, async ({ page }) => {
    await installShim(page);
    await page.goto("/?demo=work-surfaces-flow");
    await page.waitForSelector('[data-testid="app-frame"]');
    await expect(page.locator(".shell-rail__tile")).toHaveCount(3);
    await replay(page, transcript);
  });
}

test("work-surfaces-flow · the live shell registers 等你处理, 任务 and 设置", async ({ page }) => {
  await installShim(page);
  await page.addInitScript(() => Reflect.set(window, "isTauri", true));
  await page.goto("/");
  await expect(page.locator(".shell-rail__tile")).toHaveCount(3);
  for (const label of ["等你处理", "任务", "设置"]) {
    await expect(page.locator(`.shell-rail__tile[aria-label="${label}"]`)).toBeVisible();
  }
});
