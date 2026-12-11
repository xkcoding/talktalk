import { Button } from "@heroui/react";
import type { CommandArgs, ProtocolError, RepoId } from "@talktalk/protocol";

import type { AgentProjectionRow } from "./agent-model.ts";
import {
  TEMPLATES_EMPTY_POEM,
  TEMPLATES_EMPTY_SOURCE,
  type CredentialOption,
  type RepoProjectionRow,
  type TemplateProjectionRow,
} from "./template-model.ts";
import { TemplateCard } from "./TemplateCard.tsx";
import type { SecretInjectionEntry } from "./TemplateCredentialSection.tsx";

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
  readonly onSaveTemplate: (args: CommandArgs<"template.save">) => Promise<boolean | void> | boolean | void;
  readonly onConfirmChecks?: (args: CommandArgs<"repo.confirmChecks">) => Promise<void> | void;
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
