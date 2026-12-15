import { expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { AppFrame, applyNavigation } from "../../src/app/AppFrame.tsx";
import { createModuleRegistry } from "../../src/app/module-registry.ts";

const ids = ["tasks", "settings"];
const initial = { selectedId: "tasks", appliedSeq: null };
const settings = { moduleId: "settings", seq: 0 };

test("each request selects once, preserving a later rail choice until the next signal", () => {
  expect(applyNavigation(initial, undefined, ids)).toBe(initial);
  const selected = applyNavigation(initial, settings, ids);
  expect(selected).toEqual({ selectedId: "settings", appliedSeq: 0 });
  const clicked = { ...selected, selectedId: "tasks" };
  expect(applyNavigation(clicked, { ...settings }, ids)).toBe(clicked);
  expect(applyNavigation(clicked, { ...settings, seq: 1 }, ids)).toEqual({ selectedId: "settings", appliedSeq: 1 });
});

test("a late signal cannot replace a rail choice or roll back the applied sequence", () => {
  const first = applyNavigation(initial, { ...settings, seq: 1 }, ids);
  const second = applyNavigation(first, { ...settings, seq: 2 }, ids);
  const clicked = { ...second, selectedId: "tasks" };
  expect(applyNavigation(clicked, { ...settings, seq: 1 }, ids)).toBe(clicked);
});

test("an unknown destination consumes its sequence even if it registers later", () => {
  const ignored = applyNavigation(initial, settings, ["tasks"]);
  expect(ignored).toEqual({ selectedId: "tasks", appliedSeq: 0 });
  expect(applyNavigation(ignored, settings, ids)).toBe(ignored);
});

const registry = createModuleRegistry([
  { id: "tasks", label: "任务", icon: "list-todo", render: () => null },
  { id: "settings", label: "设置", icon: "settings", render: () => null },
]);

test("the first render already marks the requested tile current", () => {
  const html = renderToStaticMarkup(createElement(AppFrame, { registry, navigate: settings }));
  const current = html.match(/<button\b[^>]*aria-current="page"[^>]*>/gu);
  expect(current).toHaveLength(1);
  expect(current?.[0]).toContain('data-module-id="settings"');
});

test("omitting navigate and passing undefined render identical markup", () => {
  expect(renderToStaticMarkup(createElement(AppFrame, { registry }))).toBe(
    renderToStaticMarkup(createElement(AppFrame, { registry, navigate: undefined })),
  );
});
