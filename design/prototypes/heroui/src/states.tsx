/* State catalogue (states.md §8, gate G5): generated from the status registry (system/status.json → status.ts).
 * Every entity × state × placement, the kinds legend, the risk tiers, the timing rules (§4) and a transition
 * player that steps through one entity's allowed edges. Nothing here names a state: words, glyphs and colours
 * all come from STATUS via StatusIndicator / RiskChip / KindLegend. `?theme=light|dark`. */
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Button, Separator } from "@heroui/react";
import "./radius";
import "./index.css";
import { ENTITIES, REASONS, RISKS, STATUS, type EntityId, type ReasonCode, type Spec } from "../../../system/status.ts";
import { KindLegend, LONG_TASK_MS, RiskChip, StatusIndicator, labelOf, type Placement, type RiskId, type StatusKey } from "./status";
import { useReducedMotion } from "./status/StatusIndicator";
import { useTheme } from "./theme";

const PLACEMENTS: Placement[] = ["dot", "icon", "label", "row"];
const WHERE_LEGEND = "R 侧栏 / 列表徽标 · H 标题 / 胶囊 · W 行（列表、过程、收件箱）· I 对话内 · B 横幅 · 通知 = macOS 通知";
const entityIds = Object.keys(ENTITIES) as EntityId[];
const nStates = Object.keys(STATUS).length;
const spec = (k: StatusKey): Spec => STATUS[k];
const firstReason = (k: StatusKey) => spec(k).reasons[0] as ReasonCode | undefined;
const stateId = (k: StatusKey) => k.slice(k.indexOf(".") + 1);

/** One indicator with the state's first reason (if any), so rows show reason copy too. */
function Indicator({ k, placement, since }: { k: StatusKey; placement: Placement; since?: number }) {
  const reason = placement === "row" ? (spec(k).defaultReason ?? firstReason(k)) : undefined;
  // `reason` is typed per key; the catalogue iterates all keys, so it widens here.
  return <StatusIndicator status={k} placement={placement} since={since} reason={reason as never} />;
}

function Section({ title, note, children, id }: { title: string; note?: string; children: ReactNode; id?: string }) {
  return (
    <section className="flex flex-col gap-3" data-section={id ?? title}>
      <div className="flex items-baseline gap-3">
        <h2 className="text-title">{title}</h2>
        {note && <span className="text-caption text-muted">{note}</span>}
      </div>
      {children}
    </section>
  );
}

/* ── Grid: entity × state × placement ───────────────────────────── */

function EntityGrid({ e }: { e: EntityId }) {
  const ent = ENTITIES[e];
  return (
    <Section title={ent.label} note={`${e} · ${ent.states.length} 个状态 · 由${ent.owner === "core" ? "核心" : "外壳"}计算`} id={e}>
      <table className="w-full table-fixed border-collapse text-ui">
        <colgroup>
          <col className="w-[148px]" />
          <col className="w-[96px]" />
          <col className="w-[60px]" />
          <col className="w-[40px]" />
          <col className="w-[272px]" />
          <col className="w-[40px]" />
          <col className="w-[44px]" />
          <col className="w-[124px]" />
          <col />
        </colgroup>
        <thead>
          <tr className="text-left text-caption text-muted">
            <th className="pb-1.5 font-normal">状态</th>
            <th className="pb-1.5 font-normal">种类</th>
            <th className="pb-1.5 font-normal">位置</th>
            <th className="pb-1.5 font-normal">通知</th>
            <th className="pb-1.5 font-normal">可转到</th>
            {PLACEMENTS.map((p) => (
              <th key={p} className="pb-1.5 font-mono font-normal">
                {p}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ent.states.map((k) => {
            const s = spec(k);
            return (
              <tr key={k} className="border-t border-separator align-middle" data-status-row={k}>
                <td className="py-1.5 pr-2 font-mono text-caption">{stateId(k)}</td>
                <td className="py-1.5 pr-2 font-mono text-caption text-muted">{s.kind}</td>
                <td className="py-1.5 pr-2 font-mono text-caption text-muted">{s.where.join(" ") || "—"}</td>
                <td className="py-1.5 pr-2 text-caption text-muted" title={s.notifyWhen}>
                  {s.notify ? (s.notifyWhen ? "条件" : "是") : "—"}
                </td>
                <td className="py-1.5 pr-2 font-mono text-caption leading-[16px] text-muted">{s.to.map(stateId).join(" · ") || "终态"}</td>
                {s.label === null ? (
                  <td colSpan={4} className="py-1.5 text-caption text-muted">
                    不显示指示（静默态）
                  </td>
                ) : (
                  PLACEMENTS.map((p) => (
                    <td key={p} className="py-1.5 pr-2">
                      <span className="flex min-h-5 items-center text-caption">
                        <Indicator k={k} placement={p} />
                        {(p === "dot" || p === "icon") && s.glyph === null && <span className="text-muted">—</span>}
                      </span>
                    </td>
                  ))
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </Section>
  );
}

/* ── Timing rules (states.md §4) ────────────────────────────────── */

function Timing() {
  const [t0] = useState(() => Date.now());
  const rows: { k: StatusKey; since: number; note: string }[] = [
    { k: "task.running", since: t0, note: "刚开始：可见时旋转" },
    { k: "task.running", since: t0 - LONG_TASK_MS - 15_000, note: "超过 60 秒：停转、摆正，用时接替（每分钟更新）" },
    { k: "approval.sending", since: t0 - 16_000, note: "发送超过 15 秒：换成等待确认的说法" },
    { k: "conversation.reconnecting", since: t0, note: "1 秒内不显示，之后出现在横幅" },
  ];
  return (
    <Section title="计时规则" note="states.md §4 · 传入 since（进入状态的时刻）">
      <ul className="grid grid-cols-2 gap-x-8 gap-y-2">
        {rows.map((r, i) => (
          <li key={i} className="flex items-center gap-3 text-ui">
            <span className="w-[200px] flex-none">
              <Indicator k={r.k} placement="row" since={r.since} />
            </span>
            <span className="text-caption text-muted">{r.note}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/* ── Transition player ──────────────────────────────────────────── */

function Player() {
  const [entity, setEntity] = useState<EntityId>("task");
  const [path, setPath] = useState<StatusKey[]>([ENTITIES.task.states[0]]);
  const [long, setLong] = useState(false);
  const [since, setSince] = useState(() => Date.now());
  const current = path[path.length - 1];
  const go = (k: StatusKey) => {
    setPath((p) => [...p, k]);
    setSince(long ? Date.now() - LONG_TASK_MS - 15_000 : Date.now());
  };
  const reset = (e: EntityId) => {
    setEntity(e);
    setPath([ENTITIES[e].states[0]]);
    setSince(long ? Date.now() - LONG_TASK_MS - 15_000 : Date.now());
  };
  const name = (k: StatusKey) => labelOf(k) || stateId(k);

  return (
    <Section title="状态转换" note="只列出注册表允许的边；同一个图形元素在状态之间形变（≤ 400 ms，减少动态效果时直接切换）">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="实体">
        {entityIds.map((e) => (
          <Button key={e} size="sm" variant={e === entity ? "tertiary" : "ghost"} aria-pressed={e === entity} onPress={() => reset(e)}>
            {ENTITIES[e].label}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-[1fr_320px] gap-6 rounded-xl bg-surface p-4">
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline gap-2">
            <code className="font-mono text-ui">{current}</code>
            <span className="text-caption text-muted">{spec(current).kind}</span>
          </div>
          <div className="flex min-h-8 items-center gap-6 text-ui" data-player-current={current}>
            {spec(current).label === null ? (
              <span className="text-caption text-muted">不显示指示（静默态）</span>
            ) : (
              PLACEMENTS.map((p) => (
                <span key={p} className="flex items-center gap-2">
                  <span className="font-mono text-caption text-muted">{p}</span>
                  {/* keyed by placement only: the same glyph element morphs from state to state */}
                  <Indicator k={current} placement={p} since={since} />
                </span>
              ))
            )}
          </div>
          <ol className="flex flex-wrap items-center gap-1 text-caption text-muted" aria-label="经过的状态">
            {path.map((k, i) => (
              <li key={i} className="flex items-center gap-1">
                {i > 0 && <span aria-hidden="true">→</span>}
                <span className={i === path.length - 1 ? "text-foreground" : undefined}>{name(k)}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-caption text-muted">下一步</span>
          <div className="flex flex-wrap gap-1.5">
            {spec(current).to.length ? (
              spec(current).to.map((t) => (
                <Button key={t} size="sm" variant="outline" onPress={() => go(t)}>
                  → {name(t)}
                </Button>
              ))
            ) : (
              <span className="text-caption text-muted">终态</span>
            )}
          </div>
          <div className="mt-auto flex items-center gap-2">
            <Button size="sm" variant="ghost" onPress={() => reset(entity)}>
              重来
            </Button>
            <Button size="sm" variant="ghost" aria-pressed={long} onPress={() => setLong((v) => !v)}>
              {long ? "✓ " : ""}模拟已过 75 秒
            </Button>
          </div>
        </div>
      </div>
    </Section>
  );
}

/* ── Page ───────────────────────────────────────────────────────── */

function Catalogue() {
  useTheme();
  const reduced = useReducedMotion();
  useEffect(() => {
    document.documentElement.dataset.ready = ""; // screenshot harness waits for this
  }, []);
  return (
    <main className="mx-auto flex w-full max-w-[1216px] flex-col gap-8 px-8 py-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-large-title">躬行 · 状态目录</h1>
        <p className="text-ui text-muted">
          生成自 <code className="font-mono">system/status.json</code> · {entityIds.length} 个实体 · {nStates} 个状态 · {Object.keys(REASONS).length} 条原因 · 每个状态只由 StatusIndicator 绘制（states.md）
        </p>
        <p className="text-caption text-muted">位置：{WHERE_LEGEND}</p>
        <p className="text-caption text-muted" data-motion-pref={reduced ? "reduce" : "full"}>
          动态效果：{reduced ? "减少（进行中的图形呼吸而不旋转；图形切换不形变；无缩放）" : "完整（进行中的图形旋转；图形切换时形变 ≤ 400 ms）"} · 截图时循环动画复位到起点
        </p>
      </header>
      <Section title="种类" note="颜色、图形、优先级按种类固定；聚合时显示优先级最高的子状态">
        <KindLegend />
      </Section>
      <Section title="风险等级" note="审批的风险单独成片：文字 + 图形 + 颜色；与状态共用色相，靠图形和文字区分">
        <div className="flex flex-wrap gap-2">
          {(Object.keys(RISKS) as RiskId[]).map((r) => (
            <RiskChip key={r} risk={r} />
          ))}
        </div>
      </Section>
      <Timing />
      <Player />
      <Separator />
      {entityIds.map((e) => (
        <EntityGrid key={e} e={e} />
      ))}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Catalogue />
  </StrictMode>,
);
