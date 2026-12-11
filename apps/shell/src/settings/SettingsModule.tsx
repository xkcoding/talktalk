import type { ProtocolError, Topic } from "@talktalk/protocol";
import { useMemo, useState } from "react";

import { commandsOf, rowsOf, useTopicRows, type WorkSurfaceChannel } from "../lanes/use-topic-rows.ts";
import type { CommandOutcome } from "../transport/command-client.ts";
import { submitAgentConfigure, submitAgentOptIn, submitAgentRecheck, submitSettingsUpdate } from "./agent-model.ts";
import { submitCredentialRemove, submitCredentialSet } from "./CredentialsPage.tsx";
import type { SettingsOutcome } from "./outcome.ts";
import { SettingsScreen } from "./SettingsScreen.tsx";
import { submitRepoConfirmChecks, submitTemplateSave } from "./template-model.ts";

const SETTINGS_TOPICS: readonly Topic[] = ["agents", "settings", "repos", "templates", "credentials"];

export interface SettingsModuleProps {
  readonly channel: WorkSurfaceChannel;
  readonly stale: boolean;
}

function asOutcome(outcome: CommandOutcome): SettingsOutcome {
  return outcome.ok ? null : { error: outcome.display.message };
}

/** The 设置 destination: agents, repo templates and credentials, all read from core rows. */
export function SettingsModule({ channel, stale }: SettingsModuleProps) {
  const rows = useTopicRows(channel, SETTINGS_TOPICS);
  const commands = useMemo(() => commandsOf(channel), [channel]);
  // The core's refusals stay on screen until the next attempt succeeds (finding 10).
  const [templateError, setTemplateError] = useState<ProtocolError | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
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
  const track = async (pending: Promise<CommandOutcome>): Promise<void> => {
    const outcome = await pending;
    setCommandError(outcome.ok ? null : outcome.display.message);
  };

  return (
    <div className="flex flex-col gap-3">
      {commandError !== null && (
        <p role="alert" data-testid="settings-command-error" className="text-ui text-foreground m-0 px-6 pt-4">
          核心拒绝了这次操作：{commandError}
        </p>
      )}
      <SettingsScreen
        agentsProps={{
          agents,
          settings,
          stale,
          onConfigure: (args) => track(submitAgentConfigure(commands, args)),
          onRecheck: (args) => track(submitAgentRecheck(commands, args)),
          onOptIn: (args) => track(submitAgentOptIn(commands, args)),
          onUpdateSettings: (args) => track(submitSettingsUpdate(commands, args)),
        }}
        templatesProps={{
          repos,
          templates,
          agents,
          credentials: credentials.map((c) => ({ id: c.id, label: `${c.service} · ${c.account}` })),
          worktreeRoot: settings.worktreeRoot,
          stale,
          validationError: templateError,
          onSaveTemplate: async (args) => {
            const outcome = await submitTemplateSave(commands, args);
            setTemplateError(outcome.ok ? null : outcome.error);
            return outcome.ok;
          },
          onConfirmChecks: (args) => track(submitRepoConfirmChecks(commands, args)),
        }}
        credentialsProps={{
          credentials,
          templateNames,
          stale,
          // No async frame holds `args` (the secret) while the result is outstanding.
          onSetCredential: (args) => submitCredentialSet(commands, args).then(asOutcome),
          onRemoveCredential: async (args) => asOutcome(await submitCredentialRemove(commands, args)),
        }}
      />
    </div>
  );
}
