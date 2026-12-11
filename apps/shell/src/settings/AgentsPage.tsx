import { Button } from "@heroui/react";
import type { AgentRow, CommandArgs, Infer, SettingsRow } from "@talktalk/protocol";
import { useEffect, useId, useRef, useState } from "react";

import { StatusIndicator, type StatusKey } from "../status/index.ts";
import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";

import "./settings.css";

export type AgentProjectionRow = Infer<typeof AgentRow>;
export type SettingsProjectionRow = Infer<typeof SettingsRow>;
export type AgentStatusKey = Extract<StatusKey, `agent.${string}`>;

export function agentStatusKey(state: AgentProjectionRow["state"]): AgentStatusKey {
  return `agent.${state}`;
}

export async function submitAgentConfigure(
  client: CommandClient,
  args: CommandArgs<"agent.configure">,
): Promise<CommandOutcome> {
  return await client.issue("agent.configure", args);
}

export async function submitAgentRecheck(
  client: CommandClient,
  args: CommandArgs<"agent.recheck">,
): Promise<CommandOutcome> {
  return await client.issue("agent.recheck", args);
}

export async function submitAgentOptIn(
  client: CommandClient,
  args: CommandArgs<"agent.optIn">,
): Promise<CommandOutcome> {
  return await client.issue("agent.optIn", args);
}

export async function submitSettingsUpdate(
  client: CommandClient,
  args: CommandArgs<"settings.update">,
): Promise<CommandOutcome> {
  return await client.issue("settings.update", args);
}

export interface AgentsPageProps {
  readonly agents: readonly AgentProjectionRow[];
  readonly settings: SettingsProjectionRow;
  readonly stale?: boolean;
  readonly optedInMap?: Readonly<Record<string, string>>;
  readonly initialOptInAgentId?: string | null;
  readonly onConfigure: (args: CommandArgs<"agent.configure">) => Promise<void> | void;
  readonly onRecheck: (args: CommandArgs<"agent.recheck">) => Promise<void> | void;
  readonly onOptIn: (args: CommandArgs<"agent.optIn">) => Promise<void> | void;
  readonly onUpdateSettings: (args: CommandArgs<"settings.update">) => Promise<void> | void;
}

const EMPTY_OPTED_IN: Readonly<Record<string, string>> = {};

interface AgentCardProps {
  readonly agent: AgentProjectionRow;
  readonly stale: boolean;
  readonly optedInVersion?: string;
  readonly openOptIn: boolean;
  readonly onOpenOptIn: () => void;
  readonly onCloseOptIn: () => void;
  readonly onConfigure: (args: CommandArgs<"agent.configure">) => Promise<void> | void;
  readonly onRecheck: (args: CommandArgs<"agent.recheck">) => Promise<void> | void;
  readonly onOptIn: (args: CommandArgs<"agent.optIn">) => Promise<void> | void;
}

function AgentCard({
  agent,
  stale,
  optedInVersion,
  openOptIn,
  onOpenOptIn,
  onCloseOptIn,
  onConfigure,
  onRecheck,
  onOptIn,
}: AgentCardProps) {
  const [binaryPath, setBinaryPath] = useState(agent.binaryPath);
  const [model, setModel] = useState(agent.model ?? "");
  const [busy, setBusy] = useState(false);
  const cancelWrapRef = useRef<HTMLDivElement>(null);
  const pathId = useId();
  const modelId = useId();
  const dialogTitleId = useId();
  const dialogDescId = useId();

  useEffect(() => {
    if (!openOptIn) return undefined;
    const cancelBtn = cancelWrapRef.current?.querySelector<HTMLButtonElement>("button");
    cancelBtn?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseOptIn();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openOptIn, onCloseOptIn]);

  const handleSaveInstance = async () => {
    const trimmedPath = binaryPath.trim();
    if (stale || busy || trimmedPath.length === 0) return;
    setBusy(true);
    try {
      const trimmedModel = model.trim();
      await onConfigure({
        instanceId: agent.id,
        driver: agent.driver,
        binaryPath: trimmedPath,
        ...(trimmedModel.length > 0 ? { model: trimmedModel } : {}),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmOptIn = async () => {
    if (stale || busy || agent.cliVersion === undefined) return;
    setBusy(true);
    try {
      await onOptIn({ instanceId: agent.id, cliVersion: agent.cliVersion });
      onCloseOptIn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      aria-label={agent.label}
      data-slot="agent-card"
      data-agent-state={agent.state}
      className="bg-surface border-separator flex flex-col gap-3 rounded-[var(--field-radius)] border p-4"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-ui text-foreground m-0 font-semibold">{agent.label}</h3>
          <span className="text-caption text-muted font-mono">{agent.driver}</span>
          {optedInVersion !== undefined && (
            <span className="text-caption text-muted" data-slot="agent-opted-in">
              已由你确认使用 {optedInVersion}
            </span>
          )}
        </div>
        <StatusIndicator status={agentStatusKey(agent.state)} placement="label" />
      </header>

      <dl className="settings-kv m-0 text-caption">
        <dt className="text-muted">检测版本</dt>
        <dd className="text-foreground m-0 font-mono">{agent.cliVersion ?? "未检测到"}</dd>

        <dt className="text-muted">已验证版本</dt>
        <dd className="text-foreground m-0 font-mono">
          {agent.pinnedVersions.length > 0 ? agent.pinnedVersions.join("、") : "无"}
        </dd>

        <dt className="text-muted">隔离方式</dt>
        <dd className="text-foreground m-0">
          {agent.capabilities.ownSandbox
            ? "独立工作区与沙盒隔离；不继承原有钩子或扩展，保留代理登录态。"
            : "由核心提供工作区与沙盒隔离；不读取代理自身登录数据。"}
        </dd>
      </dl>

      {agent.coverageGaps.length > 0 && (
        <div
          data-slot="agent-coverage-gaps"
          className="bg-background border-separator flex flex-col gap-1 rounded-[var(--radius)] border px-3 py-2"
        >
          <span className="text-caption text-foreground font-medium">审批覆盖缺口（以下动作无法由核心拦截）</span>
          <ul className="m-0 list-disc pl-5 text-caption text-muted">
            {agent.coverageGaps.map((gap) => (
              <li key={gap}>{gap}</li>
            ))}
          </ul>
        </div>
      )}

      {agent.state === "not_installed" && (
        <div
          data-slot="agent-guidance-not-installed"
          className="bg-background border-separator flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border px-3 py-2 text-caption text-muted"
        >
          <span>没有在当前路径中找到可执行文件。请安装或指定正确路径后重新检测。</span>
          <Button
            type="button"
            variant="tertiary"
            size="sm"
            {...(stale ? { "aria-disabled": true } : {})}
            onPress={() => {
              if (!stale) void onRecheck({ instanceId: agent.id });
            }}
          >
            重新检测
          </Button>
        </div>
      )}

      {agent.state === "not_logged_in" && (
        <div
          data-slot="agent-guidance-not-logged-in"
          className="bg-background border-separator flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border px-3 py-2 text-caption text-muted"
        >
          <span>请先在终端使用该工具自带的登录命令完成登录，躬行不会读取其本地登录信息。</span>
          <Button
            type="button"
            variant="tertiary"
            size="sm"
            {...(stale ? { "aria-disabled": true } : {})}
            onPress={() => {
              if (!stale) void onRecheck({ instanceId: agent.id });
            }}
          >
            重新检测
          </Button>
        </div>
      )}

      {agent.state === "untested" && agent.cliVersion !== undefined && (
        <div
          data-slot="agent-guidance-untested"
          className="bg-background border-separator flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border px-3 py-2 text-caption text-muted"
        >
          <span>
            检测到版本 {agent.cliVersion}，不在已验证范围（{agent.pinnedVersions.join("、")}）内。
          </span>
          <Button
            type="button"
            variant="tertiary"
            size="sm"
            data-testid="agent-open-opt-in"
            {...(stale ? { "aria-disabled": true } : {})}
            onPress={() => {
              if (!stale) onOpenOptIn();
            }}
          >
            仍然使用 {agent.cliVersion}
          </Button>
        </div>
      )}

      {openOptIn && agent.cliVersion !== undefined && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={dialogTitleId}
          aria-describedby={dialogDescId}
          data-slot="agent-opt-in-dialog"
          className="bg-background border-separator flex flex-col gap-3 rounded-[var(--field-radius)] border p-4"
        >
          <h4 id={dialogTitleId} className="text-ui text-foreground m-0 font-semibold">
            确认使用未验证版本 {agent.cliVersion}？
          </h4>
          <p id={dialogDescId} className="text-caption text-muted m-0">
            当前检测到版本 {agent.cliVersion}，已验证版本为 {agent.pinnedVersions.join("、")}。
            协议细节可能变化，确认后将在派发卡片上标出该版本。
          </p>
          <div ref={cancelWrapRef} className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="tertiary"
              size="sm"
              data-default-action="true"
              onPress={() => onCloseOptIn()}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              data-testid="agent-confirm-opt-in"
              isPending={busy}
              onPress={() => {
                void handleConfirmOptIn();
              }}
            >
              仍然使用
            </Button>
          </div>
        </div>
      )}

      <div className="border-separator grid grid-cols-1 gap-3 border-t pt-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={pathId} className="text-caption text-muted">
            可执行文件路径
          </label>
          <input
            id={pathId}
            type="text"
            value={binaryPath}
            disabled={stale || busy}
            onChange={(event) => setBinaryPath(event.currentTarget.value)}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={modelId} className="text-caption text-muted">
            模型名称
          </label>
          <input
            id={modelId}
            type="text"
            value={model}
            disabled={stale || busy}
            onChange={(event) => setModel(event.currentTarget.value)}
            placeholder="默认模型"
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>
      </div>

      <div className="flex justify-end">
        <Button
          type="button"
          variant="tertiary"
          size="sm"
          isPending={busy}
          {...(stale ? { "aria-disabled": true } : {})}
          onPress={() => {
            void handleSaveInstance();
          }}
        >
          保存实例配置
        </Button>
      </div>
    </article>
  );
}

export function AgentsPage({
  agents,
  settings,
  stale = false,
  optedInMap = EMPTY_OPTED_IN,
  initialOptInAgentId = null,
  onConfigure,
  onRecheck,
  onOptIn,
  onUpdateSettings,
}: AgentsPageProps) {
  const [optInAgentId, setOptInAgentId] = useState<string | null>(initialOptInAgentId);
  const [pathText, setPathText] = useState(settings.path.join("\n"));
  const [httpProxy, setHttpProxy] = useState(settings.proxy.http ?? "");
  const [httpsProxy, setHttpsProxy] = useState(settings.proxy.https ?? "");
  const [noProxyText, setNoProxyText] = useState((settings.proxy.noProxy ?? []).join(", "));
  const [savingEnv, setSavingEnv] = useState(false);

  const envPathId = useId();
  const httpId = useId();
  const httpsId = useId();
  const noProxyId = useId();

  const handleSaveEnvironment = async () => {
    if (stale || savingEnv) return;
    setSavingEnv(true);
    try {
      const pathEntries = pathText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const noProxy = noProxyText
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      const http = httpProxy.trim();
      const https = httpsProxy.trim();
      await onUpdateSettings({
        patch: {
          path: pathEntries,
          proxy: {
            ...(http.length > 0 ? { http } : {}),
            ...(https.length > 0 ? { https } : {}),
            ...(noProxy.length > 0 ? { noProxy } : {}),
          },
        },
      });
    } finally {
      setSavingEnv(false);
    }
  };

  return (
    <section aria-label="编码代理设置" data-slot="settings-agents-page" className="flex flex-col gap-4">
      <div className="flex flex-col gap-3">
        {agents.map((agent) => {
          const opted = optedInMap[agent.id];
          return (
            <AgentCard
              key={agent.id}
              agent={agent}
              stale={stale}
              {...(opted !== undefined ? { optedInVersion: opted } : {})}
              openOptIn={optInAgentId === agent.id}
              onOpenOptIn={() => setOptInAgentId(agent.id)}
              onCloseOptIn={() => setOptInAgentId(null)}
              onConfigure={onConfigure}
              onRecheck={onRecheck}
              onOptIn={onOptIn}
            />
          );
        })}
      </div>

      <section
        aria-label="代理环境配置"
        data-slot="agents-env-section"
        className="bg-surface border-separator flex flex-col gap-3 rounded-[var(--field-radius)] border p-4"
      >
        <div className="flex flex-col gap-1">
          <h3 className="text-ui text-foreground m-0 font-semibold">环境变量与代理</h3>
          <p className="text-caption text-muted m-0" data-slot="env-applies-afterwards-note">
            修改仅对之后启动的任务生效，已在执行中的任务保持原有环境变量。
          </p>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={envPathId} className="text-caption text-muted">
            PATH 目录（每行一条）
          </label>
          <textarea
            id={envPathId}
            rows={3}
            value={pathText}
            disabled={stale || savingEnv}
            onChange={(event) => setPathText(event.currentTarget.value)}
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={httpId} className="text-caption text-muted">
              HTTP 代理
            </label>
            <input
              id={httpId}
              type="text"
              value={httpProxy}
              disabled={stale || savingEnv}
              onChange={(event) => setHttpProxy(event.currentTarget.value)}
              placeholder="http://127.0.0.1:7890"
              className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={httpsId} className="text-caption text-muted">
              HTTPS 代理
            </label>
            <input
              id={httpsId}
              type="text"
              value={httpsProxy}
              disabled={stale || savingEnv}
              onChange={(event) => setHttpsProxy(event.currentTarget.value)}
              placeholder="http://127.0.0.1:7890"
              className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={noProxyId} className="text-caption text-muted">
            直连名单（逗号分隔）
          </label>
          <input
            id={noProxyId}
            type="text"
            value={noProxyText}
            disabled={stale || savingEnv}
            onChange={(event) => setNoProxyText(event.currentTarget.value)}
            placeholder="localhost, 127.0.0.1"
            className="bg-background border-separator text-caption text-foreground rounded-[var(--radius)] border px-2.5 py-1.5 font-mono"
          />
        </div>

        <div className="flex justify-end">
          <Button
            type="button"
            variant="primary"
            size="sm"
            isPending={savingEnv}
            data-testid="save-env-btn"
            {...(stale ? { "aria-disabled": true } : {})}
            onPress={() => {
              void handleSaveEnvironment();
            }}
          >
            保存环境配置
          </Button>
        </div>
      </section>
    </section>
  );
}
