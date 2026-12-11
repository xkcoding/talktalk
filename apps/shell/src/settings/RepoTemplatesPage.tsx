import { Button } from "@heroui/react";
import type { CommandArgs, ProtocolError, RepoId } from "@talktalk/protocol";
import { useId, useState } from "react";

import type { AgentProjectionRow } from "./AgentsPage.tsx";
import {
  ALWAYS_OWNER_EFFECTS,
  clampFixRounds,
  formatArgvLines,
  formatTemplateValidationError,
  MAX_FIX_ROUNDS,
  parseArgvLines,
  parsePlainLines,
  TEMPLATES_EMPTY_POEM,
  TEMPLATES_EMPTY_SOURCE,
  type CredentialOption,
  type RepoProjectionRow,
  type TemplateProjectionRow,
} from "./template-model.ts";
import { TemplateCredentialSection, type SecretInjectionEntry } from "./TemplateCredentialSection.tsx";

import "./settings.css";

export interface RepoTemplatesPageProps {
  readonly repos: readonly RepoProjectionRow[];
  readonly templates: readonly TemplateProjectionRow[];
  readonly agents: readonly AgentProjectionRow[];
  readonly credentials: readonly CredentialOption[];
  readonly worktreeRoot: string;
  readonly stale?: boolean;
  readonly validationError?: ProtocolError | null;
  readonly initialFixRoundsInput?: number;
  readonly initialPendingInjection?: SecretInjectionEntry | null;
  readonly onAddRepo?: () => void;
  readonly onSaveTemplate: (args: CommandArgs<"template.save">) => Promise<void> | void;
  readonly onConfirmChecks?: (args: CommandArgs<"repo.confirmChecks">) => Promise<void> | void;
}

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
  readonly onSaveTemplate: (args: CommandArgs<"template.save">) => Promise<void> | void;
  readonly onConfirmChecks?: (args: CommandArgs<"repo.confirmChecks">) => Promise<void> | void;
}

function TemplateCard({
  repo,
  template,
  agents,
  credentials,
  worktreeRoot,
  stale,
  validationError,
  initialFixRoundsInput,
  initialPendingInjection = null,
  onSaveTemplate,
  onConfirmChecks,
}: TemplateCardProps) {
  const [defaultAgentId, setDefaultAgentId] = useState(agents[0]?.id ?? "");
  const [readPathsText, setReadPathsText] = useState(template.scope.readPaths.join("\n"));
  const [writePathsText, setWritePathsText] = useState(template.scope.writePaths.join("\n"));
  const [execAllowText, setExecAllowText] = useState(formatArgvLines(template.scope.exec.allow));
  const [execDenyText, setExecDenyText] = useState(formatArgvLines(template.scope.exec.deny));
  const [prefixText, setPrefixText] = useState(formatArgvLines(template.scope.prefixAllowlist));
  const [hostsText, setHostsText] = useState(template.scope.network.hosts.join("\n"));
  const [methodsText, setMethodsText] = useState(template.scope.network.methods.join(", "));
  const [secrets, setSecrets] = useState<readonly SecretInjectionEntry[]>(template.scope.secrets);
  const [fixRoundsState, setFixRoundsState] = useState(() =>
    clampFixRounds(initialFixRoundsInput ?? template.budget.maxFixRounds),
  );
  const [maxTurns, setMaxTurns] = useState(template.budget.maxTurns);
  const [saving, setSaving] = useState(false);

  const rootId = useId();
  const agentId = useId();
  const prefixId = useId();
  const fixId = useId();

  const handleSave = async () => {
    if (stale || saving) return;
    setSaving(true);
    try {
      await onSaveTemplate({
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
        <div className="flex flex-col gap-1">
          <span className="text-caption text-muted">允许读取路径</span>
          <textarea
            aria-label="允许读取路径"
            rows={2}
            value={readPathsText}
            disabled={stale}
            onChange={(event) => setReadPathsText(event.currentTarget.value)}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-caption text-muted">允许写入路径</span>
          <textarea
            aria-label="允许写入路径"
            rows={2}
            value={writePathsText}
            disabled={stale}
            onChange={(event) => setWritePathsText(event.currentTarget.value)}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <span className="text-caption text-muted">命令允许列表</span>
          <textarea
            aria-label="命令允许列表"
            rows={2}
            value={execAllowText}
            disabled={stale}
            onChange={(event) => setExecAllowText(event.currentTarget.value)}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-caption text-muted">命令拒绝列表</span>
          <textarea
            aria-label="命令拒绝列表"
            rows={2}
            value={execDenyText}
            disabled={stale}
            onChange={(event) => setExecDenyText(event.currentTarget.value)}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={prefixId} className="text-caption text-muted">
            前缀白名单（解释器不可加入）
          </label>
          <textarea
            id={prefixId}
            rows={2}
            value={prefixText}
            disabled={stale}
            onChange={(event) => setPrefixText(event.currentTarget.value)}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-caption text-muted">允许访问的主机</span>
          <textarea
            aria-label="允许访问的主机"
            rows={2}
            value={hostsText}
            disabled={stale}
            onChange={(event) => setHostsText(event.currentTarget.value)}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>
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
            <li key={effect.id}>{effect.label} · 始终由你决定</li>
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
          {...(stale ? { "aria-disabled": true } : {})}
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

export function RepoTemplatesPage({
  repos,
  templates,
  agents,
  credentials,
  worktreeRoot,
  stale = false,
  validationError = null,
  initialFixRoundsInput,
  initialPendingInjection = null,
  onAddRepo,
  onSaveTemplate,
  onConfirmChecks,
}: RepoTemplatesPageProps) {
  if (repos.length === 0) {
    return (
      <section
        aria-label="仓库模板为空"
        data-slot="templates-empty"
        className="flex flex-col items-center justify-center gap-3 py-12 text-center"
      >
        <p className="empty-line__text text-foreground m-0">{TEMPLATES_EMPTY_POEM}</p>
        <p className="text-caption text-muted m-0">{TEMPLATES_EMPTY_SOURCE}</p>
        {onAddRepo !== undefined && (
          <Button type="button" variant="primary" size="sm" onPress={() => onAddRepo()}>
            添加仓库
          </Button>
        )}
      </section>
    );
  }

  const templateByRepo = new Map<RepoId, TemplateProjectionRow>();
  for (const tpl of templates) {
    templateByRepo.set(tpl.repoId, tpl);
  }

  return (
    <section aria-label="仓库模板设置" data-slot="settings-templates-page" className="flex flex-col gap-4">
      {repos.map((repo) => {
        const template = templateByRepo.get(repo.id);
        if (template === undefined) return null;
        return (
          <TemplateCard
            key={template.id}
            repo={repo}
            template={template}
            agents={agents}
            credentials={credentials}
            worktreeRoot={worktreeRoot}
            stale={stale}
            validationError={validationError}
            {...(initialFixRoundsInput !== undefined ? { initialFixRoundsInput } : {})}
            initialPendingInjection={initialPendingInjection}
            onSaveTemplate={onSaveTemplate}
            {...(onConfirmChecks !== undefined ? { onConfirmChecks } : {})}
          />
        );
      })}
    </section>
  );
}
