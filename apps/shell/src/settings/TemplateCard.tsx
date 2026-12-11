import { Button } from "@heroui/react";
import type { CommandArgs, ProtocolError } from "@talktalk/protocol";
import { useId, useRef, useState } from "react";

import type { AgentProjectionRow } from "./agent-model.ts";
import {
  ALWAYS_OWNER_EFFECTS,
  clampFixRounds,
  formatArgvLines,
  formatTemplateValidationError,
  MAX_FIX_ROUNDS,
  parseArgvLines,
  parsePlainLines,
  type CredentialOption,
  type RepoProjectionRow,
  type TemplateProjectionRow,
} from "./template-model.ts";
import { TemplateCredentialSection, type SecretInjectionEntry } from "./TemplateCredentialSection.tsx";

interface TemplateCardProps {
  readonly repo: RepoProjectionRow;
  readonly template: TemplateProjectionRow;
  readonly agents: readonly AgentProjectionRow[];
  readonly credentials: readonly CredentialOption[];
  readonly worktreeRoot: string;
  readonly stale: boolean;
  readonly validationError: ProtocolError | null;
  readonly initialFixRoundsInput?: number;
  readonly initialPendingInjection?: SecretInjectionEntry | null;
  /** Resolves `false` when the core refused the save; anything else counts as saved. */
  readonly onSaveTemplate: (args: CommandArgs<"template.save">) => Promise<boolean | void> | boolean | void;
  readonly onConfirmChecks?: (args: CommandArgs<"repo.confirmChecks">) => Promise<void> | void;
}

const AREA_CLASS =
  "bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono";

/** One rule list: a labelled two-row text area (one entry per line). */
function AreaField(props: {
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-caption text-muted">{props.label}</span>
      <textarea
        aria-label={props.label}
        rows={2}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.currentTarget.value)}
        className={AREA_CLASS}
      />
    </div>
  );
}

interface TemplateFormProps extends TemplateCardProps {
  /** The newest version the core sent; differs from `template.version` only while the form is a draft. */
  readonly latestVersion: number;
  readonly onEdit: () => void;
  /** The edit count when a save was sent; the draft is cleared only if nothing changed since. */
  readonly editCount: () => number;
  readonly onSaved: (editCountAtSave: number) => void;
  readonly onReload: () => void;
}

function TemplateForm({
  repo,
  template,
  latestVersion,
  onEdit,
  editCount,
  onSaved,
  onReload,
  agents,
  credentials,
  worktreeRoot,
  stale,
  validationError,
  initialFixRoundsInput,
  initialPendingInjection = null,
  onSaveTemplate,
  onConfirmChecks,
}: TemplateFormProps) {
  const conflict = latestVersion !== template.version;
  const [defaultAgentId, setDefaultAgentId] = useState(agents[0]?.id ?? "");
  const [readPathsText, setReadPathsTextRaw] = useState(template.scope.readPaths.join("\n"));
  const [writePathsText, setWritePathsTextRaw] = useState(template.scope.writePaths.join("\n"));
  const [execAllowText, setExecAllowTextRaw] = useState(formatArgvLines(template.scope.exec.allow));
  const [execDenyText, setExecDenyTextRaw] = useState(formatArgvLines(template.scope.exec.deny));
  const [prefixText, setPrefixTextRaw] = useState(formatArgvLines(template.scope.prefixAllowlist));
  const [hostsText, setHostsTextRaw] = useState(template.scope.network.hosts.join("\n"));
  const [methodsText, setMethodsTextRaw] = useState(template.scope.network.methods.join(", "));
  const [secrets, setSecretsRaw] = useState<readonly SecretInjectionEntry[]>(template.scope.secrets);
  const [fixRoundsState, setFixRoundsStateRaw] = useState(() =>
    clampFixRounds(initialFixRoundsInput ?? template.budget.maxFixRounds),
  );
  const [maxTurns, setMaxTurnsRaw] = useState(template.budget.maxTurns);
  const [saving, setSaving] = useState(false);
  // Any edit makes the form a draft over `template.version` (finding 5).
  const withEdit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      onEdit();
    };
  const setReadPathsText = withEdit(setReadPathsTextRaw);
  const setWritePathsText = withEdit(setWritePathsTextRaw);
  const setExecAllowText = withEdit(setExecAllowTextRaw);
  const setExecDenyText = withEdit(setExecDenyTextRaw);
  const setPrefixText = withEdit(setPrefixTextRaw);
  const setHostsText = withEdit(setHostsTextRaw);
  const setMethodsText = withEdit(setMethodsTextRaw);
  const setSecrets = withEdit(setSecretsRaw);
  const setFixRoundsState = withEdit(setFixRoundsStateRaw);
  const setMaxTurns = withEdit(setMaxTurnsRaw);

  const rootId = useId();
  const agentId = useId();
  const fixId = useId();

  const handleSave = async () => {
    if (stale || saving || conflict) return;
    setSaving(true);
    try {
      const countAtSave = editCount();
      const saved = await onSaveTemplate({
        template: {
          templateId: template.id,
          repoId: repo.id,
          taskKind: template.taskKind,
          scope: {
            readPaths: parsePlainLines(readPathsText),
            writePaths: parsePlainLines(writePathsText),
            exec: {
              allow: parseArgvLines(execAllowText),
              deny: parseArgvLines(execDenyText),
            },
            prefixAllowlist: parseArgvLines(prefixText),
            network: {
              hosts: parsePlainLines(hostsText),
              methods: methodsText
                .split(",")
                .map((m) => m.trim())
                .filter((m) => m.length > 0),
            },
            secrets: [...secrets],
          },
          budget: {
            maxTurns: Math.max(1, maxTurns),
            maxFixRounds: fixRoundsState.value,
            wallClockMs: template.budget.wallClockMs,
          },
        },
      });
      if (saved !== false) onSaved(countAtSave);
    } finally {
      setSaving(false);
    }
  };

  return (
    <article
      aria-label={`${repo.label} 模板`}
      data-slot="repo-template-card"
      data-repo-id={repo.id}
      className="bg-surface border-separator flex flex-col gap-4 rounded-[var(--field-radius)] border p-4"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h3 className="text-ui text-foreground m-0 font-semibold">{repo.label}</h3>
            <span className="text-caption text-muted font-mono">v{template.version}</span>
            <span className="text-caption text-muted">{template.taskKind === "change" ? "变更任务" : "自由任务"}</span>
          </div>
          <span className="text-caption text-muted font-mono">{repo.path}</span>
        </div>
        {!repo.checksConfirmed && onConfirmChecks !== undefined && (
          <Button
            type="button"
            variant="primary"
            size="sm"
            {...(stale ? { "aria-disabled": true } : {})}
            onPress={() => {
              if (!stale) void onConfirmChecks({ repoId: repo.id, checks: [...repo.defaultChecks] });
            }}
          >
            确认默认检查
          </Button>
        )}
      </header>

      <p className="text-caption text-muted m-0" data-slot="template-versioning-note">
        每次保存都会生成新版本；已在执行中的任务保留启动时的模板版本，不受本次修改影响。
      </p>

      {conflict && (
        <div
          role="alert"
          data-testid="template-draft-conflict"
          className="bg-background border-separator text-caption text-foreground flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border px-3 py-2"
        >
          <span>
            模板已更新到 v{latestVersion}，你的修改基于 v{template.version}，不能保存。载入新版本后再修改。
          </span>
          <Button type="button" size="sm" variant="tertiary" onPress={onReload}>
            载入新版本
          </Button>
        </div>
      )}

      {validationError !== null && (
        <div
          role="alert"
          data-slot="template-validation-error"
          className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-3 py-2"
        >
          {formatTemplateValidationError(validationError)}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={rootId} className="text-caption text-muted">
            工作区根目录
          </label>
          <input
            id={rootId}
            type="text"
            readOnly
            value={worktreeRoot}
            className="bg-background border-separator text-caption text-muted rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={agentId} className="text-caption text-muted">
            默认编码代理
          </label>
          <select
            id={agentId}
            value={defaultAgentId}
            disabled={stale}
            onChange={(event) => setDefaultAgentId(event.currentTarget.value)}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5"
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <AreaField label="允许读取路径" value={readPathsText} disabled={stale} onChange={setReadPathsText} />
        <AreaField label="允许写入路径" value={writePathsText} disabled={stale} onChange={setWritePathsText} />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <AreaField label="命令允许列表" value={execAllowText} disabled={stale} onChange={setExecAllowText} />
        <AreaField label="命令拒绝列表" value={execDenyText} disabled={stale} onChange={setExecDenyText} />
        <AreaField label="前缀白名单（解释器不可加入）" value={prefixText} disabled={stale} onChange={setPrefixText} />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <AreaField label="允许访问的主机" value={hostsText} disabled={stale} onChange={setHostsText} />
        <div className="flex flex-col gap-1">
          <span className="text-caption text-muted">允许的请求方法</span>
          <input
            aria-label="允许的请求方法"
            type="text"
            value={methodsText}
            disabled={stale}
            onChange={(event) => setMethodsText(event.currentTarget.value)}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>
      </div>

      <section
        aria-label="始终由你决定的操作"
        data-slot="external-effects-readonly"
        className="bg-background border-separator flex flex-col gap-1.5 rounded-[var(--radius)] border px-3 py-2"
      >
        <span className="text-caption text-foreground font-medium">以下对外操作始终由你逐条决定，不可预设放行</span>
        <ul className="m-0 flex list-none flex-wrap gap-3 p-0 text-caption text-muted">
          {ALWAYS_OWNER_EFFECTS.map((effect) => (
            <li key={effect.id}>{effect.label}：始终由你决定</li>
          ))}
        </ul>
      </section>

      <TemplateCredentialSection
        credentials={credentials}
        secrets={secrets}
        stale={stale}
        initialPendingInjection={initialPendingInjection}
        onChangeSecrets={setSecrets}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={fixId} className="text-caption text-muted">
            自动修复上限（最多 {MAX_FIX_ROUNDS} 轮）
          </label>
          <input
            id={fixId}
            type="number"
            min={0}
            max={MAX_FIX_ROUNDS}
            value={fixRoundsState.value}
            disabled={stale}
            onChange={(event) => setFixRoundsState(clampFixRounds(Number(event.currentTarget.value)))}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono tabular-nums"
          />
          {fixRoundsState.reason !== null && (
            <span className="text-caption text-muted" data-slot="fix-rounds-cap-reason">
              {fixRoundsState.reason}
            </span>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-caption text-muted">单次尝试最大轮次</span>
          <input
            aria-label="单次尝试最大轮次"
            type="number"
            min={1}
            value={maxTurns}
            disabled={stale}
            onChange={(event) => setMaxTurns(Math.max(1, Number(event.currentTarget.value)))}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono tabular-nums"
          />
        </div>
      </div>

      <div className="flex justify-end">
        <Button
          type="button"
          variant="primary"
          size="sm"
          isPending={saving}
          {...(stale || conflict ? { "aria-disabled": true } : {})}
          onPress={() => {
            void handleSave();
          }}
        >
          保存模板
        </Button>
      </div>
    </article>
  );
}

/**
 * A template's editor. The form is built from one version; a newer version from the core replaces
 * it while the form is untouched, and while it is a draft the card shows the conflict and refuses
 * to save until the owner loads the new version (finding 5: never save stale scope or injections).
 */
export function TemplateCard(props: TemplateCardProps) {
  const [loaded, setLoaded] = useState(props.template);
  const [dirty, setDirty] = useState(false);
  // Edits made while a save is outstanding stay a draft after its acknowledgement (round 2, new #2).
  const edits = useRef(0);
  if (props.template.version !== loaded.version && !dirty) setLoaded(props.template);
  const reload = () => {
    setDirty(false);
    setLoaded(props.template);
  };
  return (
    <TemplateForm
      key={loaded.version}
      {...props}
      template={loaded}
      latestVersion={props.template.version}
      onEdit={() => {
        edits.current += 1;
        setDirty(true);
      }}
      editCount={() => edits.current}
      onSaved={(countAtSave) => {
        if (countAtSave === edits.current) setDirty(false);
      }}
      onReload={reload}
    />
  );
}
