import { Button } from "@heroui/react";
import type { CommandArgs, CredentialId, CredentialRow, Infer } from "@talktalk/protocol";
import { useEffect, useId, useRef, useState } from "react";

import { ModalDialog } from "../review/ModalDialog.tsx";
import { RISKS, StatusIndicator, type StatusKey } from "../status/index.ts";

import "./settings.css";
import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";
import { outcomeError, outcomeUnknown, type SettingsOutcome } from "./outcome.ts";

export type CredentialProjectionRow = Infer<typeof CredentialRow>;
export type CredentialStatusKey = Extract<StatusKey, `credential.${string}`>;

export const CREDENTIALS_EMPTY_POEM = "君子藏器于身，待时而动。";
export const CREDENTIALS_EMPTY_SOURCE = "《周易·系辞下》";

function credentialStatusKey(state: CredentialProjectionRow["state"]): CredentialStatusKey {
  return `credential.${state}`;
}

/** A secret goes out once through the one-shot path: never queued, never resent (finding 1). */
export function submitCredentialSet(
  client: Pick<CommandClient, "issueOnce">,
  args: CommandArgs<"credential.set">,
): Promise<CommandOutcome> {
  // Not async: no frame of this helper (holding `args`) waits for the result.
  return client.issueOnce("credential.set", args);
}

export async function submitCredentialRemove(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"credential.remove">,
): Promise<CommandOutcome> {
  return await client.issue("credential.remove", args);
}

export interface CredentialsPageProps {
  readonly credentials: readonly CredentialProjectionRow[];
  readonly templateNames?: Readonly<Record<string, string>>;
  readonly stale?: boolean;
  readonly initialEnterId?: CredentialId | null;
  readonly initialRemoveId?: CredentialId | null;
  readonly onAddCredential?: () => void;
  readonly onSetCredential: (args: CommandArgs<"credential.set">) => Promise<SettingsOutcome> | SettingsOutcome;
  readonly onRemoveCredential: (args: CommandArgs<"credential.remove">) => Promise<SettingsOutcome> | SettingsOutcome;
}

const EMPTY_TEMPLATE_NAMES: Readonly<Record<string, string>> = {};

export function readAndClearSecretInput(input: { value: string } | null): string {
  if (input === null) return "";
  const raw = input.value;
  input.value = "";
  return raw;
}

function clearInputRef(ref: { current: HTMLInputElement | null }): void {
  if (ref.current !== null) {
    ref.current.value = "";
  }
}

export function CredentialsPage({
  credentials,
  templateNames = EMPTY_TEMPLATE_NAMES,
  stale = false,
  initialEnterId = null,
  initialRemoveId = null,
  onAddCredential,
  onSetCredential,
  onRemoveCredential,
}: CredentialsPageProps) {
  const [enteringId, setEnteringId] = useState<CredentialId | null>(initialEnterId);
  // The core's refusal of the last write or removal; the sheet or dialog stays open with it.
  const [setError, setSetError] = useState<string | null>(null);
  const [setUnknown, setSetUnknown] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<CredentialId | null>(initialRemoveId);
  const [busy, setBusy] = useState(false);

  // Uncontrolled masked input ref: value is read once on submit and wiped synchronously.
  const secretInputRef = useRef<HTMLInputElement>(null);
  const enterSheetRef = useRef<HTMLDialogElement>(null);
  const cancelWrapRef = useRef<HTMLDivElement>(null);
  const inFlightRef = useRef(false);

  const secretFieldId = useId();
  const enterTitleId = useId();
  const removeTitleId = useId();
  const removeDescId = useId();

  const credentialWord = RISKS.credential.label;
  const keychainDenied = credentials.some((row) => row.state === "keychain_denied");
  const enteringRow = credentials.find((row) => row.id === enteringId) ?? null;
  const removingRow = credentials.find((row) => row.id === removingId) ?? null;

  useEffect(() => {
    const ref = secretInputRef;
    return () => {
      clearInputRef(ref);
    };
  }, []);

  useEffect(() => {
    if (removingRow === null) return undefined;
    const cancelBtn = cancelWrapRef.current?.querySelector<HTMLButtonElement>("button");
    cancelBtn?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !inFlightRef.current) {
        event.preventDefault();
        setRemovingId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [removingRow]);

  const handleCancelEnter = () => {
    clearInputRef(secretInputRef);
    setSetError(null);
    setSetUnknown(false);
    setEnteringId(null);
  };

  const handleSubmitSecret = async () => {
    if (enteringRow === null || stale || keychainDenied || busy || inFlightRef.current) {
      clearInputRef(secretInputRef);
      return;
    }
    let rawValue: string | null = readAndClearSecretInput(secretInputRef.current);
    if (rawValue.length === 0) return;

    inFlightRef.current = true;
    setBusy(true);
    try {
      const pending = onSetCredential({
        credentialId: enteringRow.id,
        service: enteringRow.service,
        account: enteringRow.account,
        kind: enteringRow.kind,
        value: rawValue,
      });
      // Drop this frame's copy before waiting: only the one-shot send ever held the value.
      rawValue = null;
      const outcome = await pending;
      const error = outcomeError(outcome);
      setSetUnknown(outcomeUnknown(outcome));
      setSetError(error);
      if (error === null) setEnteringId(null);
    } finally {
      clearInputRef(secretInputRef);
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  const handleConfirmRemove = async () => {
    if (removingRow === null || stale || keychainDenied || busy || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    try {
      const error = outcomeError(await onRemoveCredential({ credentialId: removingRow.id }));
      setRemoveError(error);
      if (error === null) setRemovingId(null);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  if (credentials.length === 0) {
    return (
      <section
        aria-label={`${credentialWord}列表为空`}
        data-slot="credentials-empty"
        className="flex flex-col items-center justify-center gap-3 py-12 text-center"
      >
        <p className="empty-line__text text-foreground m-0">{CREDENTIALS_EMPTY_POEM}</p>
        <p className="text-caption text-muted m-0">{CREDENTIALS_EMPTY_SOURCE}</p>
        {onAddCredential !== undefined && (
          <Button
            type="button"
            variant="primary"
            size="sm"
            {...(stale ? { "aria-disabled": true } : {})}
            onPress={() => {
              if (!stale) onAddCredential();
            }}
          >
            添加{credentialWord}
          </Button>
        )}
      </section>
    );
  }

  const dependentsText = (row: CredentialProjectionRow): string => {
    if (row.usedBy.length === 0) return "当前没有仓库模板引用该项";
    return row.usedBy.map((id) => templateNames[id] ?? id).join("、");
  };

  return (
    <section aria-label={`${credentialWord}管理`} data-slot="settings-credentials-page" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-muted m-0">
          所有值仅存放在 macOS 钥匙串里，躬行不显示、不记录，也不写入工作区。
        </p>
        {onAddCredential !== undefined && (
          <Button
            type="button"
            variant="tertiary"
            size="sm"
            isDisabled={keychainDenied}
            {...(stale && !keychainDenied ? { "aria-disabled": true } : {})}
            onPress={() => {
              if (!stale && !keychainDenied) onAddCredential();
            }}
          >
            添加{credentialWord}
          </Button>
        )}
      </div>

      {keychainDenied && (
        <div
          role="alert"
          data-slot="keychain-denied-block"
          className="bg-surface border-separator flex flex-col gap-1 rounded-[var(--field-radius)] border p-4"
        >
          <p className="text-ui text-foreground m-0 font-medium">
            钥匙串拒绝了躬行核心的访问，当前无法检查或注入任务所需项目。
          </p>
          <p className="text-caption text-muted m-0">请在“钥匙串访问”中允许“躬行核心”读取相关项目，然后回到这里。</p>
        </div>
      )}

      <ul className="settings-rows bg-surface border-separator m-0 list-none rounded-[var(--field-radius)] border p-0">
        {credentials.map((row) => {
          const refLabel = `${row.service} · ${row.account}`;
          const actionDisabled = keychainDenied;
          return (
            <li
              key={row.id}
              data-slot="credential-row"
              data-credential-state={row.state}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ui text-foreground font-medium">{refLabel}</span>
                  <span className="text-caption text-muted font-mono">{row.service}</span>
                  <span className="text-caption text-muted">值不显示</span>
                </div>
                <span className="text-caption text-muted">引用模板：{dependentsText(row)}</span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <StatusIndicator status={credentialStatusKey(row.state)} placement="label" />
                <Button
                  type="button"
                  variant="tertiary"
                  size="sm"
                  isDisabled={actionDisabled}
                  data-testid={`cred-enter-${row.id}`}
                  {...(stale && !actionDisabled ? { "aria-disabled": true } : {})}
                  onPress={() => {
                    if (!stale && !actionDisabled) {
                      clearInputRef(secretInputRef);
                      setEnteringId(row.id);
                    }
                  }}
                >
                  {row.state === "not_set" ? "输入值" : "重新输入"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  isDisabled={actionDisabled}
                  data-testid={`cred-remove-${row.id}`}
                  {...(stale && !actionDisabled ? { "aria-disabled": true } : {})}
                  onPress={() => {
                    if (!stale && !actionDisabled) setRemovingId(row.id);
                  }}
                >
                  删除
                </Button>
              </div>
            </li>
          );
        })}
      </ul>

      {enteringRow !== null && !keychainDenied && (
        <ModalDialog
          labelledBy={enterTitleId}
          slot="credential-enter-sheet"
          className="bg-surface border-separator flex w-full flex-col gap-3 rounded-[var(--field-radius)] border p-4 text-left"
          cancelDisabled={busy}
          onCancel={handleCancelEnter}
          dialogRef={enterSheetRef}
        >
          <h3 id={enterTitleId} className="text-ui text-foreground m-0 font-semibold">
            {enteringRow.state === "not_set" ? "输入" : "重新输入"}“{enteringRow.service} · {enteringRow.account}”
          </h3>
          <div className="flex flex-col gap-1">
            <label htmlFor={secretFieldId} className="text-caption text-muted">
              新的值
            </label>
            <input
              ref={secretInputRef}
              id={secretFieldId}
              type="password"
              autoComplete="off"
              defaultValue=""
              disabled={stale || busy}
              onBlur={(event) => {
                // Wipe input when focus leaves the sheet entirely without submitting.
                const nextFocus = event.relatedTarget;
                const stayedInside = nextFocus instanceof Node && (enterSheetRef.current?.contains(nextFocus) ?? false);
                if (!stayedInside && !inFlightRef.current) clearInputRef(secretInputRef);
              }}
              className="bg-background border-separator text-ui text-foreground rounded-[var(--radius)] border px-3 py-1.5 font-mono"
            />
            <span className="text-caption text-muted">保存到钥匙串后只显示状态，不再显示这个值。</span>
          </div>
          {setError !== null && setUnknown && (
            <p role="alert" data-testid="credential-set-unknown" className="text-ui text-foreground m-0">
              连接在保存时中断，无法确认钥匙串里是否已写入。值没有保留，也不会重发；等这一行的状态更新后核对，需要时再输入。
            </p>
          )}
          {setError !== null && !setUnknown && (
            <p role="alert" data-testid="credential-set-error" className="text-ui text-foreground m-0">
              没有保存：{setError}值没有保留，请重新输入。
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="tertiary" size="sm" isDisabled={busy} onPress={handleCancelEnter}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              isPending={busy}
              data-testid="cred-save-secret"
              {...(stale ? { "aria-disabled": true } : {})}
              onPress={() => {
                void handleSubmitSecret();
              }}
            >
              保存到钥匙串
            </Button>
          </div>
        </ModalDialog>
      )}

      {removingRow !== null && (
        <ModalDialog
          role="alertdialog"
          labelledBy={removeTitleId}
          describedBy={removeDescId}
          slot="credential-remove-dialog"
          className="bg-surface border-separator flex max-w-md flex-col gap-3 rounded-[var(--field-radius)] border p-5 shadow-lg"
          cancelDisabled={busy}
          onCancel={() => setRemovingId(null)}
        >
          <h3 id={removeTitleId} className="text-title text-foreground m-0">
            删除{credentialWord}“{removingRow.service} · {removingRow.account}”？
          </h3>
          <p id={removeDescId} className="text-ui text-muted m-0">
            钥匙串里的值会被删除；依赖模板（{dependentsText(removingRow)}）之后的派发不再注入该项。这一步不能撤销。
          </p>
          {removeError !== null && (
            <p role="alert" data-testid="credential-remove-error" className="text-ui text-foreground m-0">
              没有删除：{removeError}
            </p>
          )}
          <div ref={cancelWrapRef} className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="tertiary"
              size="sm"
              data-default-action="true"
              isDisabled={busy}
              onPress={() => setRemovingId(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              isPending={busy}
              data-testid="cred-confirm-remove"
              onPress={() => {
                void handleConfirmRemove();
              }}
            >
              删除
            </Button>
          </div>
        </ModalDialog>
      )}
    </section>
  );
}
