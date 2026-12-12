import { Button, Card, Checkbox, Tooltip } from "@heroui/react";
import type { CommandArgs, RepoId } from "@talktalk/protocol";
import { useState } from "react";

import { labelOf, RISKS } from "../status/registry.ts";
import { RiskChip } from "../status/RiskChip.tsx";
import {
  collectDispatchCoverageGaps,
  evaluateDispatchReadiness,
  type DispatchAgentOption,
  type DispatchCheckItem,
  type DispatchPreflightResult,
  type DispatchRepoOption,
  type DispatchTemplateOption,
} from "./dispatch-model.ts";

export interface DispatchSheetProps {
  readonly repos: readonly DispatchRepoOption[];
  readonly changes: readonly string[];
  readonly agents: readonly DispatchAgentOption[];
  readonly templates: readonly DispatchTemplateOption[];
  readonly preflight: DispatchPreflightResult;
  readonly stale?: boolean;
  readonly busy?: boolean;
  readonly initialRepoId?: RepoId;
  readonly initialChangeId?: string;
  readonly onConfirmChecks?: (repoId: RepoId, checks: readonly DispatchCheckItem[]) => void;
  readonly onDispatch: (args: CommandArgs<"task.dispatch">) => void;
  readonly onCancel?: () => void;
}

export function DispatchSheet({
  repos,
  changes,
  agents,
  templates,
  preflight,
  stale = false,
  busy = false,
  initialRepoId,
  initialChangeId,
  onConfirmChecks,
  onDispatch,
  onCancel,
}: DispatchSheetProps) {
  const [repoId, setRepoId] = useState<RepoId | null>(() => initialRepoId ?? repos[0]?.id ?? null);
  const [changeId, setChangeId] = useState<string>(() => initialChangeId ?? changes[0] ?? "");
  const [instanceId, setInstanceId] = useState<DispatchAgentOption["id"] | null>(() => agents[0]?.id ?? null);
  const repoTemplates = templates.filter((t) => t.repoId === repoId);
  const [templateId, setTemplateId] = useState<DispatchTemplateOption["id"] | null>(
    () => repoTemplates[0]?.id ?? templates[0]?.id ?? null,
  );

  const selectedRepo = repos.find((r) => r.id === repoId);
  const selectedAgent = agents.find((a) => a.id === instanceId);
  const selectedTemplate = repoTemplates.find((t) => t.id === templateId) ?? repoTemplates[0];

  const [selectedCheckIds, setSelectedCheckIds] = useState<ReadonlySet<string>>(
    () => new Set((selectedRepo?.defaultChecks ?? []).filter((c) => c.sideEffects === "none").map((c) => c.id)),
  );

  const coverageGaps = collectDispatchCoverageGaps(selectedAgent, selectedTemplate);
  const credentialRefs = selectedTemplate?.credentialRefs ?? [];
  const staleReason = `${labelOf("core.disconnected")}，暂时无法派发`;
  const readiness = evaluateDispatchReadiness({
    stale,
    staleReason,
    repo: selectedRepo,
    changeId,
    agent: selectedAgent,
    preflight,
  });

  const toggleCheck = (id: string, checked: boolean) => {
    setSelectedCheckIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleConfirmChecks = () => {
    if (selectedRepo === undefined || stale) return;
    const confirmed = selectedRepo.defaultChecks.filter((c) => selectedCheckIds.has(c.id));
    onConfirmChecks?.(selectedRepo.id, confirmed);
  };

  const handleDispatch = () => {
    if (readiness.blocked || busy || selectedRepo === undefined || selectedAgent === undefined) return;
    onDispatch({
      repoId: selectedRepo.id,
      kind: "change",
      changeId,
      instanceId: selectedAgent.id,
      ...(selectedTemplate !== undefined ? { templateId: selectedTemplate.id } : {}),
    });
  };

  return (
    <Card className="mx-auto flex w-full max-w-[680px] flex-col gap-4 p-5" data-testid="dispatch-sheet">
      <Card.Header className="flex-row items-center justify-between gap-2 p-0">
        <Card.Title>派发 OpenSpec 变更</Card.Title>
      </Card.Header>

      <Card.Content className="flex flex-col gap-4 p-0">
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-caption text-muted">
            <span>仓库</span>
            <select
              aria-label="选择仓库"
              className="bg-surface-secondary text-ui text-foreground rounded-lg px-2.5 py-1.5"
              value={repoId ?? ""}
              onChange={(e) => {
                const match = repos.find((r) => r.id === e.target.value);
                if (match !== undefined) setRepoId(match.id);
              }}
            >
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-caption text-muted">
            <span>变更</span>
            <select
              aria-label="选择变更"
              className="bg-surface-secondary text-ui text-foreground rounded-lg px-2.5 py-1.5 font-mono"
              value={changeId}
              onChange={(e) => setChangeId(e.target.value)}
            >
              {changes.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-caption text-muted">
            <span>编码代理</span>
            <select
              aria-label="选择编码代理"
              className="bg-surface-secondary text-ui text-foreground rounded-lg px-2.5 py-1.5"
              value={instanceId ?? ""}
              onChange={(e) => {
                const match = agents.find((a) => a.id === e.target.value);
                if (match !== undefined) setInstanceId(match.id);
              }}
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                  {a.cliVersion !== undefined ? ` (${a.cliVersion})` : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-caption text-muted">
            <span>仓库模板</span>
            <select
              aria-label="选择仓库模板"
              className="bg-surface-secondary text-ui text-foreground rounded-lg px-2.5 py-1.5"
              value={selectedTemplate?.id ?? ""}
              onChange={(e) => {
                const match = repoTemplates.find((t) => t.id === e.target.value);
                if (match !== undefined) setTemplateId(match.id);
              }}
            >
              {repoTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {!preflight.ok && (
          <div
            role="alert"
            className="bg-surface-secondary rounded-lg px-3.5 py-2.5 text-ui"
            data-testid="dispatch-preflight-refusal"
            data-refusal-code={preflight.code}
          >
            {preflight.reason}
          </div>
        )}

        {selectedRepo !== undefined && !selectedRepo.checksConfirmed && (
          <section
            className="bg-surface-secondary flex flex-col gap-2.5 rounded-lg px-3.5 py-3"
            data-testid="dispatch-first-checks"
          >
            <p className="text-ui m-0 font-medium">首次派发到 {selectedRepo.label}，请确认默认检查命令</p>
            <div className="flex flex-col gap-2">
              {selectedRepo.defaultChecks.map((check) => {
                const cmdText = check.argv.join(" ");
                return (
                  <Checkbox
                    key={check.id}
                    isSelected={selectedCheckIds.has(check.id)}
                    onChange={(v) => toggleCheck(check.id, v)}
                    aria-label={cmdText}
                  >
                    <Checkbox.Content>
                      <Checkbox.Control>
                        <Checkbox.Indicator />
                      </Checkbox.Control>
                      <code className="text-code font-mono">{cmdText}</code>
                      {check.sideEffects === "external" && (
                        <span className="text-caption text-muted">有{RISKS.external.label}副作用，默认作为手动项</span>
                      )}
                    </Checkbox.Content>
                  </Checkbox>
                );
              })}
            </div>
            <div>
              <Button
                size="sm"
                variant="tertiary"
                data-testid="dispatch-confirm-checks"
                isDisabled={stale}
                onPress={handleConfirmChecks}
              >
                确认默认检查
              </Button>
            </div>
          </section>
        )}

        {coverageGaps.length > 0 && (
          <section className="flex flex-col gap-1.5" data-testid="dispatch-coverage-gaps">
            <h3 className="text-caption text-muted m-0 font-medium">审批覆盖缺口（该代理无法拦截的操作类）</h3>
            <ul className="bg-surface-secondary m-0 flex list-disc flex-col gap-1 rounded-lg py-2 pr-3 pl-6 text-ui">
              {coverageGaps.map((gap) => (
                <li key={gap}>{gap}</li>
              ))}
            </ul>
          </section>
        )}

        {credentialRefs.length > 0 && (
          <section className="flex flex-col gap-1.5" data-testid="dispatch-credentials">
            <h3 className="text-caption text-muted m-0 font-medium">将注入的{RISKS.credential.label}</h3>
            <ul className="bg-surface-secondary m-0 flex list-none flex-col gap-1.5 rounded-lg px-3 py-2 text-ui">
              {credentialRefs.map((ref) => (
                <li key={ref.envName} className="flex flex-wrap items-center gap-2">
                  <code className="text-code font-mono">{ref.envName}</code>
                  <span className="text-muted" aria-hidden="true">
                    ←
                  </span>
                  <span>{ref.credentialName}</span>
                  <RiskChip risk="credential" />
                </li>
              ))}
            </ul>
          </section>
        )}
      </Card.Content>

      <Card.Footer className="flex-row items-center justify-end gap-2 p-0 pt-2">
        {onCancel !== undefined && (
          <Button size="sm" variant="tertiary" onPress={onCancel}>
            取消
          </Button>
        )}
        {readiness.blocked ? (
          <Tooltip delay={150}>
            <Tooltip.Trigger>
              <Button
                size="sm"
                variant="primary"
                className="min-h-[28px] opacity-55"
                aria-disabled="true"
                aria-label={`派发，${readiness.reason ?? ""}`}
                data-testid="dispatch-submit"
                onPress={() => undefined}
              >
                派发
              </Button>
            </Tooltip.Trigger>
            <Tooltip.Content>{readiness.reason}</Tooltip.Content>
          </Tooltip>
        ) : (
          <Button
            size="sm"
            variant="primary"
            className="min-h-[28px]"
            isPending={busy}
            data-testid="dispatch-submit"
            onPress={handleDispatch}
          >
            派发
          </Button>
        )}
      </Card.Footer>
    </Card>
  );
}
