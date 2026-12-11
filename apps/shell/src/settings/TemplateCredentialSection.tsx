import { Button } from "@heroui/react";
import type { CredentialId } from "@talktalk/protocol";
import { useEffect, useId, useRef, useState } from "react";

import { ModalDialog } from "../review/ModalDialog.tsx";
import { RISKS } from "../status/index.ts";
import type { CredentialOption } from "./template-model.ts";

export interface SecretInjectionEntry {
  readonly credentialId: CredentialId;
  readonly envName: string;
}

export interface TemplateCredentialSectionProps {
  readonly credentials: readonly CredentialOption[];
  readonly secrets: readonly SecretInjectionEntry[];
  readonly stale: boolean;
  readonly initialPendingInjection?: SecretInjectionEntry | null;
  readonly onChangeSecrets: (next: readonly SecretInjectionEntry[]) => void;
}

export function TemplateCredentialSection({
  credentials,
  secrets,
  stale,
  initialPendingInjection = null,
  onChangeSecrets,
}: TemplateCredentialSectionProps) {
  const [pendingInjection, setPendingInjection] = useState<SecretInjectionEntry | null>(initialPendingInjection);
  const [draftCredId, setDraftCredId] = useState<string>(credentials[0]?.id ?? "");
  const [draftEnvName, setDraftEnvName] = useState("");

  const cancelWrapRef = useRef<HTMLDivElement>(null);
  const credSelectId = useId();
  const envInputId = useId();
  const dialogTitleId = useId();
  const dialogDescId = useId();

  useEffect(() => {
    if (pendingInjection === null) return undefined;
    const cancelBtn = cancelWrapRef.current?.querySelector<HTMLButtonElement>("button");
    cancelBtn?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPendingInjection(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingInjection]);

  const credLabel = (id: CredentialId): string => credentials.find((item) => item.id === id)?.label ?? id;

  const credentialWord = RISKS.credential.label;
  const pendingCredName = pendingInjection !== null ? credLabel(pendingInjection.credentialId) : "";

  return (
    <section
      aria-label={`注入的${credentialWord}`}
      data-slot="template-credentials"
      className="bg-background border-separator flex flex-col gap-2 rounded-[var(--radius)] border px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-caption text-foreground font-medium">注入的{credentialWord}</span>
        <span className="text-caption text-muted">每张派发卡片都会列出注入项，可随时撤销。</span>
      </div>

      {secrets.length > 0 && (
        <ul className="settings-rows m-0 list-none p-0 text-caption">
          {secrets.map((entry) => (
            <li
              key={`${entry.credentialId}:${entry.envName}`}
              className="flex flex-wrap items-center justify-between gap-2 py-1.5"
            >
              <span className="font-mono text-foreground">
                {entry.envName} ← {credLabel(entry.credentialId)}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid={`revoke-secret-${entry.envName}`}
                onPress={() => {
                  onChangeSecrets(
                    secrets.filter(
                      (item) => !(item.credentialId === entry.credentialId && item.envName === entry.envName),
                    ),
                  );
                }}
              >
                撤销
              </Button>
            </li>
          ))}
        </ul>
      )}

      {credentials.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={credSelectId} className="text-caption text-muted">
              选择{credentialWord}
            </label>
            <select
              id={credSelectId}
              value={draftCredId}
              disabled={stale}
              onChange={(event) => setDraftCredId(event.currentTarget.value)}
              className="bg-surface border-separator text-caption text-foreground rounded-[var(--radius)] border px-2 py-1"
            >
              {credentials.map((cred) => (
                <option key={cred.id} value={cred.id}>
                  {cred.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={envInputId} className="text-caption text-muted">
              环境变量名
            </label>
            <input
              id={envInputId}
              type="text"
              value={draftEnvName}
              disabled={stale}
              placeholder="NPM_TOKEN"
              onChange={(event) => setDraftEnvName(event.currentTarget.value)}
              className="bg-surface border-separator text-caption text-foreground rounded-[var(--radius)] border px-2 py-1 font-mono"
            />
          </div>
          <Button
            type="button"
            variant="tertiary"
            size="sm"
            data-testid="add-credential-injection"
            onPress={() => {
              const env = draftEnvName.trim();
              const cred = credentials.find((item) => item.id === draftCredId);
              if (cred !== undefined && env.length > 0) {
                setPendingInjection({ credentialId: cred.id, envName: env });
              }
            }}
          >
            添加注入
          </Button>
        </div>
      )}

      {pendingInjection !== null && (
        <ModalDialog
          role="alertdialog"
          labelledBy={dialogTitleId}
          describedBy={dialogDescId}
          slot="credential-injection-confirm"
          className="bg-surface border-separator flex flex-col gap-2 rounded-[var(--field-radius)] border p-3"
          onCancel={() => setPendingInjection(null)}
        >
          <h4 id={dialogTitleId} className="text-ui text-foreground m-0 font-semibold">
            确认注入{credentialWord}“{pendingCredName}”？
          </h4>
          <p id={dialogDescId} className="text-caption text-muted m-0">
            高风险确认：任务启动时将以环境变量{" "}
            <code className="font-mono text-foreground">{pendingInjection.envName}</code> 传入“
            {pendingCredName}”。该条目会在每张派发卡片上显示，且可随时撤销。
          </p>
          <div ref={cancelWrapRef} className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="tertiary"
              size="sm"
              data-default-action="true"
              onPress={() => setPendingInjection(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              data-testid="confirm-credential-injection"
              onPress={() => {
                onChangeSecrets([...secrets, pendingInjection]);
                setPendingInjection(null);
                setDraftEnvName("");
              }}
            >
              确认注入
            </Button>
          </div>
        </ModalDialog>
      )}
    </section>
  );
}
