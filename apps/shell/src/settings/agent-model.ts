import type { AgentRow, CommandArgs, Infer, SettingsRow } from "@talktalk/protocol";

import type { StatusKey } from "../status/index.ts";
import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";

export type AgentProjectionRow = Infer<typeof AgentRow>;
export type SettingsProjectionRow = Infer<typeof SettingsRow>;
export type AgentStatusKey = Extract<StatusKey, `agent.${string}`>;

export function agentStatusKey(state: AgentProjectionRow["state"]): AgentStatusKey {
  return `agent.${state}`;
}

export async function submitAgentConfigure(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"agent.configure">,
): Promise<CommandOutcome> {
  return await client.issue("agent.configure", args);
}

export async function submitAgentRecheck(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"agent.recheck">,
): Promise<CommandOutcome> {
  return await client.issue("agent.recheck", args);
}

export async function submitAgentOptIn(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"agent.optIn">,
): Promise<CommandOutcome> {
  return await client.issue("agent.optIn", args);
}

export async function submitSettingsUpdate(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"settings.update">,
): Promise<CommandOutcome> {
  return await client.issue("settings.update", args);
}
