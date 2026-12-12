import type { ReactNode } from "react";

import { AgentsPage, CredentialsPage, RepoTemplatesPage, type AgentProjectionRow } from "../../settings/index.ts";
import type { WorkSurfaceStateId } from "../work-surface-states.ts";
import {
  DEMO_AGENT_NOT_INSTALLED,
  DEMO_AGENT_READY,
  DEMO_AGENT_UNTESTED,
  DEMO_CRED_OPTIONS,
  DEMO_CREDENTIAL_ENTER_ID,
  DEMO_CREDENTIAL_REMOVE_ID,
  DEMO_CREDENTIALS,
  DEMO_CREDENTIALS_DENIED,
  DEMO_REPOS,
  DEMO_SETTINGS,
  DEMO_TEMPLATE_NAMES,
  DEMO_TEMPLATES,
} from "./fixtures-settings.ts";

const noop = () => undefined;

function agents(agent: AgentProjectionRow, optIn: boolean) {
  return (
    <AgentsPage
      agents={[agent]}
      settings={DEMO_SETTINGS}
      initialOptInAgentId={optIn ? agent.id : null}
      onConfigure={noop}
      onRecheck={noop}
      onOptIn={noop}
      onUpdateSettings={noop}
    />
  );
}

function templates(empty: boolean, inject = false) {
  return (
    <RepoTemplatesPage
      {...(inject
        ? { initialPendingInjection: { credentialId: DEMO_CREDENTIAL_ENTER_ID, envName: "SENTRY_TOKEN" } }
        : {})}
      repos={empty ? [] : inject ? DEMO_REPOS.slice(0, 1) : DEMO_REPOS}
      templates={empty ? [] : inject ? DEMO_TEMPLATES.slice(0, 1) : DEMO_TEMPLATES}
      agents={[DEMO_AGENT_READY]}
      credentials={DEMO_CRED_OPTIONS}
      worktreeRoot={DEMO_SETTINGS.worktreeRoot}
      onAddRepo={noop}
      onSaveTemplate={noop}
      onConfirmChecks={noop}
    />
  );
}

function credentials(
  rows: typeof DEMO_CREDENTIALS,
  dialog: { readonly enter?: typeof DEMO_CREDENTIAL_ENTER_ID; readonly remove?: typeof DEMO_CREDENTIAL_REMOVE_ID } = {},
) {
  return (
    <CredentialsPage
      credentials={rows}
      templateNames={DEMO_TEMPLATE_NAMES}
      initialEnterId={dialog.enter ?? null}
      initialRemoveId={dialog.remove ?? null}
      onAddCredential={noop}
      onSetCredential={noop}
      onRemoveCredential={noop}
    />
  );
}

export const SETTINGS_STATES: Record<WorkSurfaceStateId<"settings">, () => ReactNode> = {
  agents: () => agents(DEMO_AGENT_READY, false),
  "agent-untested": () => agents(DEMO_AGENT_UNTESTED, true),
  "agent-not-installed": () => agents(DEMO_AGENT_NOT_INSTALLED, false),
  templates: () => templates(false),
  "templates-empty": () => templates(true),
  "template-inject": () => templates(false, true),
  credentials: () => credentials(DEMO_CREDENTIALS),
  "credentials-denied": () => credentials(DEMO_CREDENTIALS_DENIED),
  "credential-enter": () => credentials(DEMO_CREDENTIALS, { enter: DEMO_CREDENTIAL_ENTER_ID }),
  "credential-remove": () => credentials(DEMO_CREDENTIALS, { remove: DEMO_CREDENTIAL_REMOVE_ID }),
  "credentials-empty": () => credentials([]),
};
