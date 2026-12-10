/* Icon catalogue: generated from system/icons.json (→ icons.ts). Every UI icon at every size token, each declared
 * morph pair with a toggle, and icons beside text and status glyphs to compare optical size and stroke.
 * Everything is drawn by <Icon> (lint rule icon-source). `?theme=light|dark`. */
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@heroui/react";
import "./radius";
import "./index.css";
import { ICONS, ICON_SIZES, Icon, LUCIDE_VERSION, MORPHS, STROKE_PX, type IconName } from "./icons";
import { StatusIndicator } from "./status";
import { useReducedMotion } from "./status/StatusIndicator";
import { useTheme } from "./theme";

const names = Object.keys(ICONS) as IconName[];

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3" data-section={title}>
      <div className="flex items-baseline gap-3">
        <h2 className="text-title">{title}</h2>
        {note && <span className="text-caption text-muted">{note}</span>}
      </div>
      {children}
    </section>
  );
}

function AllIcons() {
  return (
    <ul className="grid grid-cols-4 gap-2">
      {names.map((n) => (
        <li key={n} className="flex flex-col gap-2 rounded-xl bg-surface p-3" data-icon-cell={n}>
          <span className="flex items-end gap-4">
            {ICON_SIZES.map((s) => (
              <Icon key={s} name={n} size={s} />
            ))}
          </span>
          <code className="font-mono text-caption">{n}</code>
          <span className="text-caption text-muted">{ICONS[n]}</span>
        </li>
      ))}
    </ul>
  );
}

function MorphPair({ m }: { m: (typeof MORPHS)[number] }) {
  const [on, setOn] = useState(false);
  const shown = on ? m.b : m.a;
  const next = on ? m.a : m.b;
  const morphs = !on || m.direction === "<->";
  return (
    <li className="flex items-center gap-4 rounded-xl bg-surface p-3" data-morph={`${m.a}:${m.b}`}>
      <Button isIconOnly variant="tertiary" aria-label={`${shown} → ${next}`} aria-pressed={on} onPress={() => setOn((v) => !v)}>
        <Icon name={shown} size={20} />
      </Button>
      <span className="flex flex-col gap-0.5">
        <span className="flex items-center gap-2 font-mono text-ui">
          {m.a} {m.direction === "<->" ? "↔" : "→"} {m.b}
        </span>
        <span className="text-caption text-muted">
          {m.use} · 下一次点击{morphs ? "形变" : "直接切换"}
        </span>
      </span>
    </li>
  );
}

/** Icons beside text and status glyphs: optical size and line weight must read as one family. */
function WithText() {
  const rows = [
    { size: 14 as const, cls: "text-caption", text: "说明文字 · 14 px 图标" },
    { size: 16 as const, cls: "text-ui", text: "界面文字 · 16 px 图标" },
    { size: 20 as const, cls: "text-title", text: "标题文字 · 20 px 图标" },
  ];
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-surface p-4">
      {rows.map((r) => (
        <span key={r.size} className={`flex items-center gap-1.5 ${r.cls}`}>
          <Icon name="paperclip" size={r.size} />
          <Icon name="copy" size={r.size} />
          <Icon name="file-text" size={r.size} />
          <Icon name="list-checks" size={r.size} />
          {r.text}（描边 {STROKE_PX[r.size]} px）
        </span>
      ))}
      <span className="flex items-center gap-1.5 text-ui">
        <Icon name="terminal" />
        <span>运行 bun test</span>
        <StatusIndicator status="step.done" placement="icon" />
        <span className="text-caption text-muted">图标与状态图形同一描边</span>
      </span>
      <span className="flex items-center gap-2">
        <Button size="sm" variant="tertiary">
          <Icon name="plus" />
          新对话
        </Button>
        <Button size="sm" variant="ghost">
          <Icon name="reply" />
          追问
        </Button>
        <Button isIconOnly size="sm" variant="primary" aria-label="发送" className="rounded-full">
          <Icon name="arrow-up" />
        </Button>
      </span>
    </div>
  );
}

function Catalogue() {
  useTheme();
  const reduced = useReducedMotion();
  useEffect(() => {
    document.documentElement.dataset.ready = ""; // screenshot harness waits for this
  }, []);
  return (
    <main className="mx-auto flex w-full max-w-[1216px] flex-col gap-8 px-8 py-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-large-title">躬行 · 图标目录</h1>
        <p className="text-ui text-muted">
          生成自 <code className="font-mono">system/icons.json</code> · {names.length} 个图标 · {MORPHS.length} 组形变 · Lucide {LUCIDE_VERSION} · 尺寸 {ICON_SIZES.join(" / ")} px · 描边 {ICON_SIZES.map((s) => STROKE_PX[s]).join(" / ")} px（随文字字号）· 只由 Icon 绘制，跟随文字颜色
        </p>
        <p className="text-caption text-muted" data-motion-pref={reduced ? "reduce" : "full"}>
          动态效果：{reduced ? "减少（图标切换不形变，直接换）" : "完整（声明过的图标对形变 ≤ 400 ms，其余直接换）"}
        </p>
      </header>
      <Section title="形变" note="只有 icons.json 声明的图标对会形变；“→” 只在正向形变，回退直接切换">
        <ul className="grid grid-cols-2 gap-2">
          {MORPHS.map((m) => (
            <MorphPair key={`${m.a}:${m.b}`} m={m} />
          ))}
        </ul>
      </Section>
      <Section title="与文字同排" note="光学尺寸和线宽应与文字、状态图形一致">
        <WithText />
      </Section>
      <Section title="全部图标" note={`每个图标依次为 ${ICON_SIZES.join(" / ")} px`}>
        <AllIcons />
      </Section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Catalogue />
  </StrictMode>,
);
