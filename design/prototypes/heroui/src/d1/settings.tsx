/* D1 · Settings (design/screens/settings/spec.md): coding agents (Codex first), repo templates (default checks
 * confirmed once; injected credentials listed), credentials (values never shown).
 * `?state=agents|agent-untested|agent-not-installed|templates|templates-empty|credentials|credentials-denied|credential-enter|credential-remove|credentials-empty`. */
import { useState, type ReactNode } from "react";
import { AlertDialog, Avatar, Button, Checkbox, Input, Label, Modal, Tabs } from "@heroui/react";
import st from "../../../../screens/settings/content.json";
import { RiskChip, StatusIndicator, type AnyStatusKey } from "../status";
import { Icon } from "../icons";
import { Frame, KV, Poem, Rows, mount, pickState } from "./common";

const STATES = ["agents", "agent-untested", "agent-not-installed", "templates", "templates-empty", "credentials", "credentials-denied", "credential-enter", "credential-remove", "credentials-empty"] as const;
type State = (typeof STATES)[number];
const state = pickState<State>(STATES, "agents");
type Tab = "agents" | "templates" | "credentials";
const initialTab: Tab = state.startsWith("agent") ? "agents" : state.startsWith("template") ? "templates" : "credentials";

function Card({ children }: { children: ReactNode }) {
  return <div className="overflow-hidden rounded-xl bg-surface shadow-surface">{children}</div>;
}
function Tag({ children }: { children: ReactNode }) {
  return <span className="inline-flex flex-none items-center rounded-md bg-default px-1.5 text-caption font-medium text-foreground">{children}</span>;
}

/* ── Agents ──────────────────────────────────────────────────── */

function Agents() {
  const c = st.agents.codex;
  const key: AnyStatusKey = state === "agent-untested" ? "agent.untested" : state === "agent-not-installed" ? "agent.not_installed" : "agent.ready";
  const rows = (
    state === "agent-untested" ? c.rows.map(([k, v]) => [k, k === "版本" ? c.untested.version : v]) : state === "agent-not-installed" ? c.rows.filter(([k]) => k === "已验证版本" || k === "隔离") : c.rows
  ) as [string, string][];
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <div className="flex items-center gap-3 px-4 py-3">
          <Avatar size="sm">
            <Avatar.Fallback>{c.mono}</Avatar.Fallback>
          </Avatar>
          <span className="text-ui font-medium">{c.name}</span>
          <Tag>{c.tag}</Tag>
          <span className="ml-auto">
            <StatusIndicator status={key} placement="label" />
          </span>
        </div>
        {state === "agent-untested" && (
          <div className="mx-4 mb-3 flex flex-col items-start gap-2 rounded-lg bg-surface-secondary px-3 py-2.5">
            <p className="m-0 text-ui">{c.untested.text}</p>
            <div className="flex items-center gap-3">
              <Button size="sm" variant="tertiary">
                {c.untested.action}
              </Button>
              <span className="text-caption text-muted">{c.untested.hint}</span>
            </div>
          </div>
        )}
        {state === "agent-not-installed" && (
          <div className="mx-4 mb-3 flex flex-col items-start gap-2 rounded-lg bg-surface-secondary px-3 py-2.5">
            <p className="m-0 text-ui">{c.notInstalled.text}</p>
            <div className="flex items-center gap-3">
              <Button size="sm" variant="tertiary">
                {c.notInstalled.action}
              </Button>
              <Button size="sm" variant="ghost">
                <Icon name="external-link" />
                {c.notInstalled.link}
              </Button>
            </div>
          </div>
        )}
        <div className="border-t border-separator px-4 py-3">
          <KV rows={rows} mono={["版本", "已验证版本", "路径"]} />
        </div>
      </Card>
      <p className="m-0 px-1 text-caption text-muted">{st.agents.later}</p>
    </div>
  );
}

/* ── Templates ───────────────────────────────────────────────── */

type Repo = (typeof st.templates.repos)[number] & Record<string, unknown>;

function Templates() {
  const t = st.templates;
  if (state === "templates-empty")
    return <Poem text={t.emptyLine.text} source={t.emptyLine.source} action={<Button variant="primary"><Icon name="plus" />{t.add}</Button>} />;
  const [talk, notes] = t.repos as Repo[];
  const k = t.keys;
  const secrets = talk.secrets as { env: string; credential: string }[];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-4 px-1">
        <p className="m-0 min-w-0 flex-1 text-ui text-muted">{t.note}</p>
        <Button size="sm" variant="tertiary">
          <Icon name="plus" />
          {t.add}
        </Button>
      </div>
      <Card>
        <div className="flex items-baseline gap-3 px-4 py-3">
          <span className="text-ui font-medium">{talk.name}</span>
          <span className="min-w-0 truncate font-mono text-caption text-muted">{talk.path}</span>
          <span className="ml-auto flex-none text-caption text-muted">{talk.confirmedAt as string}</span>
          <Button size="sm" variant="ghost">
            {t.edit}
          </Button>
        </div>
        <div className="border-t border-separator px-4 py-3">
          <KV
            mono={[k.prepare, k.worktrees]}
            rows={[
              [
                k.checks,
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {(talk.checks as [string, string][]).map(([cmd, src]) => (
                    <li key={cmd} className="flex items-baseline gap-2">
                      <code className="font-mono text-code">{cmd}</code>
                      <span className="text-caption text-muted">{src}</span>
                    </li>
                  ))}
                </ul>,
              ],
              [k.prepare, talk.prepare as string],
              [k.worktrees, talk.worktrees as string],
              [k.fixes, talk.fixes as string],
              [k.network, talk.network as string],
              [
                k.secrets,
                <div className="flex flex-col gap-1">
                  {secrets.map((s) => (
                    <span key={s.env} className="flex flex-wrap items-center gap-2">
                      <code className="font-mono text-code">{s.env}</code>
                      <span className="text-muted" aria-hidden="true">
                        ←
                      </span>
                      <span>{s.credential}</span>
                      <RiskChip risk="credential" />
                    </span>
                  ))}
                  <span className="text-caption text-muted">{talk.secretsNote as string}</span>
                </div>,
              ],
            ]}
          />
        </div>
      </Card>
      <Card>
        <div className="flex items-baseline gap-3 px-4 py-3">
          <span className="text-ui font-medium">{notes.name}</span>
          <span className="min-w-0 truncate font-mono text-caption text-muted">{notes.path}</span>
        </div>
        <div className="flex flex-col gap-3 border-t border-separator px-4 py-3">
          <p className="m-0 text-ui">{notes.unconfirmed as string}</p>
          <div className="flex flex-col gap-2">
            <span className="text-caption text-muted">{k.checks}</span>
            {(notes.detected as [string, string, boolean][]).map(([cmd, src, on]) => (
              <Checkbox key={cmd} defaultSelected={on} aria-label={cmd}>
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <code className="font-mono text-code">{cmd}</code>
                  <span className="text-caption text-muted">{src}</span>
                </Checkbox.Content>
              </Checkbox>
            ))}
            <p className="m-0 text-caption text-muted">{notes.detectedNote as string}</p>
          </div>
          <div>
            <Button variant="primary">{t.confirm}</Button>
          </div>
        </div>
      </Card>
    </div>
  );
}

/* ── Credentials ─────────────────────────────────────────────── */

function EnterSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const e = st.credentials.enter;
  return (
    <Modal.Backdrop isOpen={open} onOpenChange={onOpenChange}>
      <Modal.Container>
        <Modal.Dialog className="sm:max-w-[420px]">
          <Modal.Header>
            <Modal.Heading>{e.title}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-2">
            <Label htmlFor="secret-value">{e.label}</Label>
            {/* The value goes straight to the Keychain; it is never echoed, stored, logged or shown again. */}
            <Input id="secret-value" type="password" autoComplete="off" autoFocus />
            <p className="m-0 text-caption text-muted">{e.hint}</p>
          </Modal.Body>
          <Modal.Footer>
            <Button slot="close" variant="tertiary">
              {e.cancel}
            </Button>
            <Button slot="close" variant="primary">
              {e.save}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function RemoveDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const r = st.credentials.removeDialog;
  return (
    <AlertDialog.Backdrop isOpen={open} onOpenChange={onOpenChange}>
      <AlertDialog.Container>
        <AlertDialog.Dialog className="sm:max-w-[420px]">
          <AlertDialog.Header>
            <AlertDialog.Heading>{r.title}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p className="m-0 text-ui">{r.body}</p>
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button slot="close" variant="tertiary" autoFocus>
              {r.cancel}
            </Button>
            <Button slot="close" variant="danger">
              {r.confirm}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

function Credentials() {
  const c = st.credentials;
  const [enter, setEnter] = useState(state === "credential-enter");
  const [remove, setRemove] = useState(state === "credential-remove");
  if (state === "credentials-empty")
    return <Poem text={c.emptyLine.text} source={c.emptyLine.source} action={<Button variant="primary"><Icon name="plus" />{c.add}</Button>} />;
  const denied = state === "credentials-denied";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-4 px-1">
        <p className="m-0 min-w-0 flex-1 text-ui text-muted">{c.note}</p>
        <Button size="sm" variant="tertiary" isDisabled={denied}>
          <Icon name="plus" />
          {c.add}
        </Button>
      </div>
      {denied && (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-xl bg-surface px-4 py-3 shadow-surface">
          <p className="m-0 text-ui">{c.denied.text}</p>
          <p className="m-0 text-ui text-muted">{c.denied.next}</p>
          <Button size="sm" variant="tertiary">
            {c.denied.action}
          </Button>
        </div>
      )}
      <Card>
        <Rows>
          {c.items.map((it) => {
            const key = (denied ? "credential.keychain_denied" : it.state) as AnyStatusKey;
            return (
              <li key={it.id} className="flex items-center gap-4 px-4 py-3" data-credential={it.id}>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-ui font-medium">{it.name}</span>
                  <span className="flex min-w-0 items-baseline gap-2 text-caption text-muted">
                    <span className="truncate font-mono">{it.service}</span>
                    <span className="truncate">· {it.usedBy}</span>
                  </span>
                </div>
                <span className="flex-none text-caption text-muted">{c.valueHidden}</span>
                <span className="flex w-[136px] flex-none flex-col items-end gap-0.5 text-caption">
                  <StatusIndicator status={key} placement="label" />
                  {"checked" in it && it.checked && !denied && <span className="text-muted tabular-nums">{it.checked}</span>}
                </span>
                <div className="flex w-[148px] flex-none justify-end gap-1">
                  <Button size="sm" variant="tertiary" isDisabled={denied} onPress={() => setEnter(true)}>
                    {it.state === "credential.not_set" ? c.set : c.reenter}
                  </Button>
                  <Button size="sm" variant="ghost" isDisabled={denied} onPress={() => setRemove(true)}>
                    {c.remove}
                  </Button>
                </div>
              </li>
            );
          })}
        </Rows>
      </Card>
      <EnterSheet open={enter} onOpenChange={setEnter} />
      <RemoveDialog open={remove} onOpenChange={setRemove} />
    </div>
  );
}

/* ── Page ────────────────────────────────────────────────────── */

function Settings() {
  const [tab, setTab] = useState<Tab>(initialTab);
  return (
    <Frame nav="settings" title={st.title}>
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-5 px-6 py-6">
        <Tabs selectedKey={tab} onSelectionChange={(k) => setTab(String(k) as Tab)} variant="secondary" align="start">
          <Tabs.ListContainer className="w-fit">
            <Tabs.List aria-label={st.title} className="w-fit">
              {(Object.keys(st.tabs) as Tab[]).map((id) => (
                <Tabs.Tab key={id} id={id} className="whitespace-nowrap px-4">
                  {st.tabs[id]}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
          <Tabs.Panel id="agents" className="pt-5">
            <Agents />
          </Tabs.Panel>
          <Tabs.Panel id="templates" className="pt-5">
            <Templates />
          </Tabs.Panel>
          <Tabs.Panel id="credentials" className="pt-5">
            <Credentials />
          </Tabs.Panel>
        </Tabs>
      </div>
    </Frame>
  );
}

mount(Settings);
