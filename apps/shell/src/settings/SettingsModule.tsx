import type { Topic } from "@talktalk/protocol";
import { useMemo } from "react";

import { commandsOf, rowsOf, useTopicRows, type WorkSurfaceChannel } from "../lanes/use-topic-rows.ts";
import { submitAgentConfigure, submitAgentOptIn, submitAgentRecheck, submitSettingsUpdate } from "./agent-model.ts";
import { submitCredentialRemove, submitCredentialSet } from "./CredentialsPage.tsx";
import { SettingsScreen } from "./SettingsScreen.tsx";
import { submitRepoConfirmChecks, submitTemplateSave } from "./template-model.ts";

const SETTINGS_TOPICS: readonly Topic[] = ["agents", "settings", "repos", "templates", "credentials"];

export interface SettingsModuleProps {
  readonly channel: WorkSurfaceChannel;
  readonly stale: boolean;
}

/** The 设置 destination: agents, repo templates and credentials, all read from core rows. */
export function SettingsModule({ channel, stale }: SettingsModuleProps) {
  const rows = useTopicRows(channel, SETTINGS_TOPICS);
  const commands = useMemo(() => commandsOf(channel), [channel]);
  const settings = rowsOf(rows, "settings")[0];
  // Nothing to edit until the core's settings row arrives; the frame shows the stale state meanwhile.
  if (settings === undefined) return null;

  const agents = rowsOf(rows, "agent");
  const repos = rowsOf(rows, "repo");
  const templates = rowsOf(rows, "template");
  const credentials = rowsOf(rows, "credential");
  const templateNames = Object.fromEntries(
    templates.map((t) => [t.id, repos.find((r) => r.id === t.repoId)?.label ?? t.id]),
  );

  return (
    <SettingsScreen
      agentsProps={{
        agents,
        settings,
        stale,
        onConfigure: async (args) => {
          await submitAgentConfigure(commands, args);
        },
        onRecheck: async (args) => {
          await submitAgentRecheck(commands, args);
        },
        onOptIn: async (args) => {
          await submitAgentOptIn(commands, args);
        },
        onUpdateSettings: async (args) => {
          await submitSettingsUpdate(commands, args);
        },
      }}
      templatesProps={{
        repos,
        templates,
        agents,
        credentials: credentials.map((c) => ({ id: c.id, label: `${c.service} · ${c.account}` })),
        worktreeRoot: settings.worktreeRoot,
        stale,
        onSaveTemplate: async (args) => {
          await submitTemplateSave(commands, args);
        },
        onConfirmChecks: async (args) => {
          await submitRepoConfirmChecks(commands, args);
        },
      }}
      credentialsProps={{
        credentials,
        templateNames,
        stale,
        onSetCredential: async (args) => {
          await submitCredentialSet(commands, args);
        },
        onRemoveCredential: async (args) => {
          await submitCredentialRemove(commands, args);
        },
      }}
    />
  );
}
