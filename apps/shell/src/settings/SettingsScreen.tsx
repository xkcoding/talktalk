import { useState } from "react";

import { RISKS } from "../status/index.ts";
import { AgentsPage, type AgentsPageProps } from "./AgentsPage.tsx";
import { CredentialsPage, type CredentialsPageProps } from "./CredentialsPage.tsx";
import { RepoTemplatesPage, type RepoTemplatesPageProps } from "./RepoTemplatesPage.tsx";

import "./settings.css";

export type SettingsTabId = "agents" | "templates" | "credentials";

export interface SettingsScreenProps {
  readonly initialTab?: SettingsTabId;
  readonly agentsProps: AgentsPageProps;
  readonly templatesProps: RepoTemplatesPageProps;
  readonly credentialsProps: CredentialsPageProps;
}

export function SettingsScreen({
  initialTab = "agents",
  agentsProps,
  templatesProps,
  credentialsProps,
}: SettingsScreenProps) {
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const credentialWord = RISKS.credential.label;

  const tabs: readonly { readonly id: SettingsTabId; readonly label: string }[] = [
    { id: "agents", label: "编码代理" },
    { id: "templates", label: "仓库模板" },
    { id: "credentials", label: credentialWord },
  ];

  return (
    <div data-slot="settings-screen" className="mx-auto flex max-w-4xl flex-col gap-4 p-6">
      <header className="flex flex-col gap-3">
        <h1 className="text-large-title text-foreground m-0">设置</h1>
        <div role="tablist" aria-label="设置分类" className="border-separator flex gap-4 border-b">
          {tabs.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-tab={item.id}
                onClick={() => setTab(item.id)}
                className={`border-b-2 pb-2 text-ui transition-colors ${
                  active ? "border-foreground text-foreground font-medium" : "border-transparent text-muted font-normal"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      {tab === "agents" && <AgentsPage {...agentsProps} />}
      {tab === "templates" && <RepoTemplatesPage {...templatesProps} />}
      {tab === "credentials" && <CredentialsPage {...credentialsProps} />}
    </div>
  );
}
