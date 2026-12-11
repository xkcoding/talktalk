import { Button } from "@heroui/react";
import type { CommandArgs } from "@talktalk/protocol";
import { useId, useState } from "react";

import type { AgentProjectionRow, SettingsProjectionRow } from "./agent-model.ts";
import { AgentCard } from "./AgentCard.tsx";

import "./settings.css";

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
