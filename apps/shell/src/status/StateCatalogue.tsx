import { Button, Separator } from "@heroui/react";
import { useState, type ReactNode } from "react";

import { Icon } from "../icons/Icon.tsx";
import { prefersReducedMotion } from "../icons/MorphGlyph.tsx";
import { KindLegend } from "./KindLegend.tsx";
import { LONG_TASK_MS, type Placement } from "./model.ts";
import {
  ENTITIES,
  labelOf,
  REASONS,
  specOf,
  STATUS,
  type EntityId,
  type ReasonCode,
  type ReasonOf,
  type RiskId,
  type StatusKey,
} from "./registry.ts";
import { RiskChip } from "./RiskChip.tsx";
import { StatusIndicator, StatusNowProvider } from "./StatusIndicator.tsx";

export const CATALOGUE_PLACEMENTS: readonly Placement[] = ["dot", "icon", "label", "row"];
export const CATALOGUE_ENTITY_IDS: readonly EntityId[] = [
  "bot",
  "conversation",
  "task",
  "step",
  "approval",
  "question",
  "job",
  "source",
  "file",
  "credential",
  "agent",
  "core",
];
export const CATALOGUE_RISK_IDS: readonly RiskId[] = [
  "scope",
  "external",
  "irreversible",
  "credential",
  "trust_config",
];

const FIXED_NOW_MS = 1_765_375_320_000;
const WHERE_LEGEND =
  "R 侧栏 / 列表徽标 · H 标题 / 胶囊 · W 行（列表、过程、收件箱）· I 对话内 · B 横幅 · 通知 = macOS 通知";

export interface CatalogueEntry {
  readonly entity: EntityId;
  readonly key: StatusKey;
  readonly placements: readonly Placement[];
}

export function buildCatalogueEntries(): readonly CatalogueEntry[] {
  const entries: CatalogueEntry[] = [];
  for (const entity of CATALOGUE_ENTITY_IDS) {
    for (const key of ENTITIES[entity].states) {
      const spec = specOf(key);
      const placements: Placement[] =
        spec.label === null ? [] : spec.glyph === null ? ["label", "row"] : [...CATALOGUE_PLACEMENTS];
      entries.push({ entity, key, placements });
    }
  }
  return entries;
}

function stateNameOf(key: StatusKey): string {
  return key.slice(key.indexOf(".") + 1);
}

function displayNameOf(key: StatusKey): string {
  return labelOf(key) || stateNameOf(key);
}

function CatalogueIndicator({
  statusKey,
  placement,
  since,
}: {
  readonly statusKey: StatusKey;
  readonly placement: Placement;
  readonly since?: number;
}) {
  const spec = specOf(statusKey);
  const firstReason: ReasonCode | undefined = spec.defaultReason ?? spec.reasons[0];
  const props: {
    status: StatusKey;
    placement: Placement;
    since?: number;
    reason?: ReasonOf<StatusKey>;
  } = {
    status: statusKey,
    placement,
  };
  if (since !== undefined) props.since = since;
  if (placement === "row" && firstReason !== undefined) props.reason = firstReason;
  return <StatusIndicator {...props} />;
}

function CatalogueSection({
  title,
  note,
  id,
  children,
}: {
  readonly title: string;
  readonly note?: string;
  readonly id?: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3" data-section={id ?? title}>
      <div className="flex items-baseline gap-3">
        <h2 className="text-title m-0">{title}</h2>
        {note !== undefined && <span className="text-caption text-muted">{note}</span>}
      </div>
      {children}
    </section>
  );
}

function EntityGrid({ entity }: { readonly entity: EntityId }) {
  const info = ENTITIES[entity];
  return (
    <CatalogueSection
      title={info.label}
      note={`${entity} · ${info.states.length} 个状态 · 由${info.owner === "core" ? "核心" : "外壳"}计算`}
      id={entity}
    >
      <table className="text-ui w-full table-fixed border-collapse">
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
          <tr className="text-caption text-muted text-left">
            <th className="pb-1.5 font-normal">状态</th>
            <th className="pb-1.5 font-normal">种类</th>
            <th className="pb-1.5 font-normal">位置</th>
            <th className="pb-1.5 font-normal">通知</th>
            <th className="pb-1.5 font-normal">可转到</th>
            {CATALOGUE_PLACEMENTS.map((p) => (
              <th key={p} className="pb-1.5 font-mono font-normal">
                {p}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {info.states.map((key) => {
            const spec = specOf(key);
            const rowSince = spec.showAfterMs !== undefined ? FIXED_NOW_MS - spec.showAfterMs - 100 : FIXED_NOW_MS;
            return (
              <tr key={key} className="border-separator border-t align-middle" data-status-row={key}>
                <td className="text-caption py-1.5 pr-2 font-mono">{stateNameOf(key)}</td>
                <td className="text-caption text-muted py-1.5 pr-2 font-mono">{spec.kind}</td>
                <td className="text-caption text-muted py-1.5 pr-2 font-mono">{spec.where.join(" ") || "—"}</td>
                <td className="text-caption text-muted py-1.5 pr-2" title={spec.notifyWhen}>
                  {spec.notify ? (spec.notifyWhen !== undefined ? "条件" : "是") : "—"}
                </td>
                <td className="text-caption text-muted py-1.5 pr-2 font-mono leading-[16px]">
                  {spec.to.map(stateNameOf).join(" · ") || "终态"}
                </td>
                {spec.label === null ? (
                  <td colSpan={4} className="text-caption text-muted py-1.5">
                    不显示指示（静默态）
                  </td>
                ) : (
                  CATALOGUE_PLACEMENTS.map((placement) => (
                    <td key={placement} className="py-1.5 pr-2" data-placement={placement}>
                      <span className="text-caption flex min-h-5 items-center">
                        <CatalogueIndicator statusKey={key} placement={placement} since={rowSince} />
                        {(placement === "dot" || placement === "icon") && spec.glyph === null && (
                          <span className="text-muted">—</span>
                        )}
                      </span>
                    </td>
                  ))
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </CatalogueSection>
  );
}

function TimingSection() {
  const rows: readonly { readonly key: StatusKey; readonly since: number; readonly note: string }[] = [
    { key: "task.running", since: FIXED_NOW_MS, note: "刚开始：可见时旋转" },
    {
      key: "task.running",
      since: FIXED_NOW_MS - LONG_TASK_MS - 15_000,
      note: "超过 60 秒：停转、摆正，用时接替（每分钟更新）",
    },
    { key: "approval.sending", since: FIXED_NOW_MS - 16_000, note: "发送超过 15 秒：换成等待确认的说法" },
    { key: "core.reconnecting", since: FIXED_NOW_MS - 1_500, note: "1 秒内不显示，之后出现在横幅" },
  ];
  return (
    <CatalogueSection title="计时规则" note="states.md §4 · 传入 since（进入状态的时刻）" id="timing">
      <ul className="m-0 grid list-none grid-cols-2 gap-x-8 gap-y-2 p-0">
        {rows.map((row) => (
          <li key={`${row.key}-${row.since}`} className="text-ui flex items-center gap-3">
            <span className="w-[200px] flex-none">
              <CatalogueIndicator statusKey={row.key} placement="row" since={row.since} />
            </span>
            <span className="text-caption text-muted">{row.note}</span>
          </li>
        ))}
      </ul>
    </CatalogueSection>
  );
}

function TransitionPlayer() {
  const [entity, setEntity] = useState<EntityId>("task");
  const [trail, setTrail] = useState<readonly { readonly step: number; readonly key: StatusKey }[]>(() => [
    { step: 0, key: ENTITIES.task.states[0] },
  ]);
  const [longMode, setLongMode] = useState(false);
  const [stepDone, setStepDone] = useState(false);
  const [darkIcon, setDarkIcon] = useState(false);

  const current = trail[trail.length - 1]?.key ?? "task.queued";
  const currentSpec = specOf(current);
  const since = longMode ? FIXED_NOW_MS - LONG_TASK_MS - 15_000 : FIXED_NOW_MS;

  const resetEntity = (next: EntityId): void => {
    setEntity(next);
    setTrail([{ step: 0, key: ENTITIES[next].states[0] }]);
  };
  const stepTo = (next: StatusKey): void => {
    setTrail((prev) => [...prev, { step: prev.length, key: next }]);
  };

  return (
    <CatalogueSection
      title="状态转换"
      note="只列出注册表允许的边；同一个图形元素在状态之间形变（≤ 400 ms，减少动态效果时直接切换）"
      id="player"
    >
      <fieldset className="m-0 flex flex-wrap gap-1.5 border-0 p-0" aria-label="实体">
        {CATALOGUE_ENTITY_IDS.map((id) => (
          <Button
            key={id}
            size="sm"
            variant={id === entity ? "tertiary" : "ghost"}
            aria-pressed={id === entity}
            onPress={() => resetEntity(id)}
          >
            {ENTITIES[id].label}
          </Button>
        ))}
      </fieldset>

      <div className="bg-surface grid grid-cols-[1fr_320px] gap-6 rounded-xl p-4">
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline gap-2">
            <code className="text-ui font-mono">{current}</code>
            <span className="text-caption text-muted">{currentSpec.kind}</span>
          </div>
          <div className="text-ui flex min-h-8 items-center gap-6" data-player-current={current}>
            {currentSpec.label === null ? (
              <span className="text-caption text-muted">不显示指示（静默态）</span>
            ) : (
              CATALOGUE_PLACEMENTS.map((placement) => (
                <span key={placement} className="flex items-center gap-2">
                  <span className="text-caption text-muted font-mono">{placement}</span>
                  <CatalogueIndicator statusKey={current} placement={placement} since={since} />
                </span>
              ))
            )}
          </div>
          <ol
            className="text-caption text-muted m-0 flex list-none flex-wrap items-center gap-1 p-0"
            aria-label="经过的状态"
          >
            {trail.map((item) => (
              <li key={item.step} className="flex items-center gap-1">
                {item.step > 0 && <span aria-hidden="true">→</span>}
                <span className={item.step === trail.length - 1 ? "text-foreground" : undefined}>
                  {displayNameOf(item.key)}
                </span>
              </li>
            ))}
          </ol>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-caption text-muted">下一步</span>
          <div className="flex flex-wrap gap-1.5">
            {currentSpec.to.length > 0 ? (
              currentSpec.to.map((target) => (
                <Button key={target} size="sm" variant="outline" onPress={() => stepTo(target)}>
                  → {displayNameOf(target)}
                </Button>
              ))
            ) : (
              <span className="text-caption text-muted">终态</span>
            )}
          </div>
          <div className="mt-auto flex items-center gap-2">
            <Button size="sm" variant="ghost" onPress={() => resetEntity(entity)}>
              重来
            </Button>
            <Button size="sm" variant="ghost" aria-pressed={longMode} onPress={() => setLongMode((v) => !v)}>
              {longMode ? "✓ " : ""}模拟已过 75 秒
            </Button>
          </div>
        </div>
      </div>

      {/* Motion probe controls exercised by apps/shell/test/motion.spec.ts */}
      {typeof window !== "undefined" && new URLSearchParams(window.location.search).has("motion-preview") && (
        <div className="bg-surface flex flex-wrap items-center gap-6 rounded-xl p-4" data-testid="motion-preview">
          <div data-testid="active-spinner">
            <StatusIndicator status="task.running" placement="row" since={FIXED_NOW_MS} />
          </div>
          <div className="flex items-center gap-3" data-testid="transition-sample">
            <StatusIndicator status={stepDone ? "step.done" : "step.running"} placement="row" since={FIXED_NOW_MS} />
            <Button size="sm" variant="secondary" onPress={() => setStepDone((v) => !v)} data-testid="toggle-step">
              切换步骤状态
            </Button>
          </div>
          <div data-testid="icon-morph-sample">
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => setDarkIcon((v) => !v)}
              data-testid="toggle-icon"
              aria-label="切换图标"
            >
              <Icon name={darkIcon ? "sun" : "moon"} />
              切换图标
            </Button>
          </div>
        </div>
      )}
    </CatalogueSection>
  );
}

export function StateCatalogue() {
  const reduced = prefersReducedMotion();
  const stateCount = Object.keys(STATUS).length;

  return (
    <StatusNowProvider value={() => FIXED_NOW_MS}>
      <main className="mx-auto flex w-full max-w-[1216px] flex-col gap-8 px-8 py-8" data-testid="state-catalogue">
        <header className="flex flex-col gap-1">
          <h1 className="text-large-title m-0">躬行 · 状态目录</h1>
          <p className="text-ui text-muted m-0">
            生成自 <code className="font-mono">system/status.json</code> · {CATALOGUE_ENTITY_IDS.length} 个实体 ·{" "}
            {stateCount} 个状态 · {Object.keys(REASONS).length} 条原因
          </p>
          <p className="text-caption text-muted m-0">位置：{WHERE_LEGEND}</p>
          <p className="text-caption text-muted m-0" data-motion-pref={reduced ? "reduce" : "full"}>
            动态效果：
            {reduced
              ? "减少（进行中的图形呼吸而不旋转；图形切换直接跳变）"
              : "完整（进行中的图形旋转；图形切换形变 ≤ 400 ms）"}
          </p>
        </header>

        <CatalogueSection title="种类" note="颜色、图形、优先级按种类固定；聚合时显示优先级最高的子状态" id="kinds">
          <KindLegend />
        </CatalogueSection>

        <CatalogueSection title="风险等级" note="审批的风险单独成片：文字 + 图形 + 颜色" id="risks">
          <div className="flex flex-wrap gap-2">
            {CATALOGUE_RISK_IDS.map((risk) => (
              <RiskChip key={risk} risk={risk} />
            ))}
          </div>
        </CatalogueSection>

        <TimingSection />
        <TransitionPlayer />
        <Separator />

        {CATALOGUE_ENTITY_IDS.map((entity) => (
          <EntityGrid key={entity} entity={entity} />
        ))}
      </main>
    </StatusNowProvider>
  );
}
