/* Fixture tests for the status and icon lint rules (lint.ts), the registry check (status.ts) and the icon check
 * (icons.ts). Run: bun test scripts/ */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { iconTree, iconViolations, registryWords, statusTree, statusViolations } from "./lint";
import { validate } from "./status";
import { usage as iconUsage, validate as validateIcons } from "./icons";

const OUT = "prototypes/heroui/src/App.tsx"; // outside src/status/
const IN = "prototypes/heroui/src/status/StatusIndicator.tsx";
const WORDS = ["运行中", "已允许一次", "外部"];
const ids = (file: string, src: string) => statusViolations(file, src, WORDS).map((v) => v.id);

describe("status-tone", () => {
  test("fires on status colour utilities outside src/status/", () => {
    expect(ids(OUT, `<span className="text-danger-soft-foreground">x</span>`)).toEqual(["status-tone"]);
    expect(ids(OUT, `<i className="size-1.5 rounded-full bg-warning" />`)).toEqual(["status-tone"]);
    expect(ids(OUT, `<b className="hover:text-accent-soft-foreground" />`)).toEqual(["status-tone"]);
    expect(ids(OUT, `<b className="border-success/40" />`)).toEqual(["status-tone"]);
    expect(ids("prototypes/heroui/src/index.css", `.x { color: var(--status-error-fg); }`)).toEqual(["status-tone"]);
  });
  test("allows them inside src/status/ and leaves neutral or primary utilities alone", () => {
    expect(ids(IN, `<span className="text-danger-soft-foreground" />`)).toEqual([]);
    expect(ids(OUT, `<Kbd className="text-accent-foreground" /><i className="bg-accent text-muted" />`)).toEqual([]);
    expect(ids("prototypes/heroui/src/themes.css", `--code-deleted: var(--danger-soft-foreground);`)).toEqual([]);
  });
});

describe("status-primitive", () => {
  test("fires on HeroUI Spinner / Chip / Badge outside src/status/", () => {
    expect(ids(OUT, `<Spinner size="sm" color="current" />`)).toEqual(["status-primitive"]);
    expect(ids(OUT, `<Chip size="sm" variant="soft"><Chip.Label>x</Chip.Label></Chip>`)).toEqual(["status-primitive"]);
    expect(ids(OUT, `<Badge.Anchor>{a}<Badge size="sm">2</Badge></Badge.Anchor>`)).toEqual(["status-primitive"]);
  });
  test("accepts an explicit non-status marker with a reason, on the line or the line above", () => {
    expect(ids(OUT, `{/* status-primitive-ok: an attachment, not a state */}\n<Chip size="lg">`)).toEqual([]);
    expect(ids(OUT, `<Chip size="lg"> {/* status-primitive-ok: a source citation */}`)).toEqual([]);
  });
  test("rejects a marker without a reason, or one two lines away", () => {
    expect(ids(OUT, `{/* status-primitive-ok: */}\n<Chip size="lg">`)).toEqual(["status-primitive"]);
    expect(ids(OUT, `// status-primitive-ok: far away\n\n<Chip size="lg">`)).toEqual(["status-primitive"]);
  });
  test("allows primitives inside src/status/", () => {
    expect(ids(IN, `<Chip size="sm" color="warning" variant="soft">`)).toEqual([]);
  });
});

describe("status-literal", () => {
  test("fires on registry words written as literals, also inside src/status/", () => {
    expect(ids(OUT, `const s = "运行中";`)).toEqual(["status-literal"]);
    expect(ids(OUT, `<span className="font-medium">{ok ? "已允许一次" : "x"}</span>`)).toEqual(["status-literal"]);
    expect(ids(IN, `<Chip.Label>外部</Chip.Label>`)).toEqual(["status-literal"]);
  });
  test("ignores comments and words that only contain a shorter registry word's characters", () => {
    expect(ids(OUT, `// 运行中 is drawn by StatusIndicator\n/* 外部 */`)).toEqual([]);
    expect(ids(OUT, `<Button>允许一次</Button>`)).toEqual([]);
  });
  test("accepts a marked message-content line", () => {
    expect(ids(OUT, `// status-literal-ok: Bot reply prose\n"脚本还在运行中。",`)).toEqual([]);
  });
  test("registry words include labels, slow labels, reasons and risk words", () => {
    const words = registryWords(JSON.parse(readFileSync(join(import.meta.dirname, "..", "system", "status.json"), "utf8")));
    for (const w of ["工作中", "等待对方确认", "已被新请求取代", "不可逆"]) expect(words).toContain(w);
  });
});

test("the current prototype tree passes all status rules", () => {
  const { files, violations } = statusTree();
  expect(files).toBeGreaterThan(10);
  expect(violations.map((v) => `${v.file}:${v.line} ${v.id} ${v.match}`)).toEqual([]);
});

describe("status:check", () => {
  const registry = () => JSON.parse(readFileSync(join(import.meta.dirname, "..", "system", "status.json"), "utf8"));
  test("the registry is valid", () => {
    expect(validate(registry())).toEqual([]);
  });
  test("rejects Lucide aliases, naming the canonical glyph", () => {
    const r = registry();
    r.entities.job.states.late.glyph = "clock-alert";
    r.risks.irreversible.glyph = "trash-2";
    expect(validate(r)).toEqual([
      'job.late.glyph: glyph "clock-alert" is an alias in lucide@1.89.0; use the canonical name "clock-exclamation-point"',
      'risks.irreversible.glyph: glyph "trash-2" is an alias in lucide@1.89.0; use the canonical name "trash"',
    ]);
  });
  test("rejects unknown transitions, duplicate states and long labels", () => {
    const r = registry();
    r.entities.task.states.queued.to.push("paused");
    r.entities.task.states.verifying.label = "运行中";
    r.entities.approval.states.allowed_for_task.label = "本任务内已允许";
    expect(validate(r)).toEqual([
      'task.queued.to: transition to unknown state "task.paused"',
      "task.verifying: identical to task.running (glyph + kind + label: loader-circle + active + 运行中)",
      'approval.allowed_for_task.label: "本任务内已允许" is 7 characters (max 6; put the rest in a reason)',
    ]);
  });
});

describe("icon-source", () => {
  const MORPHS = [{ a: "arrow-up", b: "square" }];
  const ICONS_IN = "prototypes/heroui/src/icons/Icon.tsx";
  const iconIds = (file: string, src: string) => iconViolations(file, src, MORPHS).map((v) => `${v.id} ${v.match}`);
  test("fires on icon package imports anywhere, including src/icons/", () => {
    expect(iconIds(OUT, `import { Copy, Xmark } from "@gravity-ui/icons";`)).toEqual(["icon-source @gravity-ui/icons"]);
    expect(iconIds(OUT, `import { Copy } from 'lucide-react';`)).toEqual(["icon-source lucide-react"]);
    expect(iconIds(ICONS_IN, `import { Sun } from "lucide";\nconst m = await import("lucide/dist/esm/icons/sun.mjs");`)).toEqual([
      "icon-source lucide",
      "icon-source lucide/dist/esm/icons/sun.mjs",
    ]);
    expect(iconIds(OUT, `import { BeakerIcon } from "@heroicons/react/24/outline";`)).toEqual(["icon-source @heroicons/react/24/outline"]);
  });
  test("fires on raw <svg>, morphicons and icon-table value imports outside src/icons/ and src/status/", () => {
    expect(iconIds(OUT, `<svg viewBox="0 0 24 24"><path d="M5 12h14" /></svg>`)).toEqual(["icon-source <svg"]);
    expect(iconIds("prototypes/heroui/icons.html", `<button><svg width="16"></svg></button>`)).toEqual(["icon-source <svg"]);
    expect(iconIds(OUT, `import { createMorph } from "morphicons/dom";`)).toEqual(["icon-source morphicons/dom"]);
    expect(iconIds(OUT, `import { NODES } from "../../../system/icons.ts";`)).toEqual(["icon-source system/icons"]);
  });
  test("allows them inside src/icons/ and src/status/, type-only icon imports, and the Icon component", () => {
    expect(iconIds(ICONS_IN, `import { createMorph } from "morphicons/dom";\nimport { MORPHS } from "../../../../system/icons.ts";`)).toEqual([]);
    expect(iconIds(IN, `<svg className="status__glyph" viewBox="0 0 24 24"><path d={d} /></svg>`)).toEqual([]);
    expect(iconIds(OUT, `import type { IconName } from "../../../system/icons.ts";\n<Icon name="copy" />`)).toEqual([]);
    expect(iconIds(OUT, `// an <svg> in a comment is not drawn\n/* import { X } from "lucide-react" */`)).toEqual([]);
  });
});

describe("icon-morph", () => {
  const MORPHS = [
    { a: "arrow-up", b: "square" },
    { a: "copy", b: "check" },
  ];
  const morphIds = (src: string) => iconViolations(OUT, src, MORPHS).map((v) => `${v.id} ${v.match}`);
  test("accepts a declared pair in either order", () => {
    expect(morphIds(`<Icon name={live ? "square" : "arrow-up"} />`)).toEqual([]);
    expect(morphIds(`<Icon size={14} name={copied ? "check" : "copy"} />`)).toEqual([]);
  });
  test("fires on an undeclared pair switched by one Icon", () => {
    expect(morphIds(`<Icon name={open ? "chevron-up" : "chevron-down"} />`)).toEqual(["icon-morph chevron-up / chevron-down"]);
    expect(morphIds(`<Icon name={dark ? "sun" : "moon"} size={16} />`)).toEqual(["icon-morph sun / moon"]);
  });
  test("ignores static names and names from data", () => {
    expect(morphIds(`<Icon name="copy" /><Icon name={iconName(s.icon)} />`)).toEqual([]);
  });
});

test("the current prototype tree passes the icon rules", () => {
  const { files, violations } = iconTree();
  expect(files).toBeGreaterThan(10);
  expect(violations.map((v) => `${v.file}:${v.line} ${v.id} ${v.match}`)).toEqual([]);
});

describe("icons:check", () => {
  const iconSet = () => JSON.parse(readFileSync(join(import.meta.dirname, "..", "system", "icons.json"), "utf8"));
  test("icons.json is valid and every listed icon is used", () => {
    expect(validateIcons(iconSet())).toEqual([]);
    expect(iconUsage(iconSet())).toEqual([]);
  });
  test("rejects Lucide aliases (naming the canonical icon) and unknown icons", () => {
    const s = iconSet();
    s.icons["trash-2"] = "x";
    s.icons["not-an-icon"] = "x";
    expect(validateIcons(s)).toEqual([
      'icons.trash-2: "trash-2" is an alias in lucide@1.89.0; use the canonical name "trash"',
      'icons.not-an-icon: "not-an-icon" does not exist in lucide@1.89.0',
    ]);
  });
  test("rejects morph pairs whose glyphs are not listed, duplicates, and revertMs on a two-way pair", () => {
    const s = iconSet();
    s.morphs.push({ a: "play", b: "pause", direction: "<->", use: "x" });
    s.morphs.push({ a: "square", b: "arrow-up", direction: "->", use: "x" });
    s.morphs.push({ a: "sun", b: "check", direction: "<->", use: "x", revertMs: 1500 });
    expect(validateIcons(s)).toEqual([
      'morphs[4].a: "play" is not a listed icon',
      'morphs[4].b: "pause" is not a listed icon',
      "morphs[5]: pair square / arrow-up is declared twice",
      'morphs[6].revertMs: only a one-way ("->") pair reverts on a timer',
    ]);
  });
  test("needs one stroke per size, 1–2 px, never thinner at a larger size", () => {
    const s = iconSet();
    s.stroke = { "14": 1.5, "16": 1.25, "20": 2.5 };
    expect(validateIcons(s)).toEqual(["stroke.16: must not be thinner than a smaller size", "stroke.20: must be a number 1–2 (rendered CSS px)"]);
    s.stroke = { "16": 1.5 };
    expect(validateIcons(s)).toEqual(["stroke: needs exactly one value per size: 14, 16, 20"]);
  });
  test("reports listed icons nobody draws", () => {
    const s = iconSet();
    s.icons["calendar"] = "unused";
    expect(iconUsage(s)).toEqual(['icons.calendar: listed but not used (no "calendar" literal in prototypes/heroui/src, prototypes/shared and no content.json icon field)']);
  });
});
