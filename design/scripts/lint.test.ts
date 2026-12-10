/* Fixture tests for the status lint rules (lint.ts) and the registry check (status.ts). Run: bun test scripts/ */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { registryWords, statusTree, statusViolations } from "./lint";
import { validate } from "./status";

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
