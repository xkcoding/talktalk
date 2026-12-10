/* D1 · Outcome unknown (design/screens/outcome-unknown/spec.md). What is known, what cannot be known, the evidence,
 * and the three owner actions 查看记录 · 标记结果 · 重新派发 — never automatic (vision P5, states.md §6.2).
 * `?state=unknown|mark|redispatch|archive|marked`. */
import { useState } from "react";
import { AlertDialog, Button, Input, Label, Radio, RadioGroup } from "@heroui/react";
import uk from "../../../../screens/outcome-unknown/content.json";
import { StatusIndicator, labelOf } from "../status";
import { Icon } from "../icons";
import { DiffStat, Frame, Path, Rows, Section, minutesAgo, mount, pickState } from "./common";

const STATES = ["unknown", "mark", "redispatch", "archive", "marked"] as const;
type State = (typeof STATES)[number];
const state = pickState<State>(STATES, "unknown");
const L = uk.labels;
const v = state === "archive" ? uk.variants.archive_unconfirmed : uk.variants.lost_contact;

function RedispatchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <AlertDialog.Backdrop isOpen={open} onOpenChange={onOpenChange}>
      <AlertDialog.Container>
        <AlertDialog.Dialog className="sm:max-w-[440px]">
          <AlertDialog.Header>
            <AlertDialog.Heading>{L.redispatchTitle}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p className="m-0 text-ui">{L.redispatchBody}</p>
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button slot="close" variant="tertiary" autoFocus>
              {L.cancel}
            </Button>
            <Button slot="close" variant="danger">
              {L.redispatch}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

function MarkPanel({ onCancel }: { onCancel: () => void }) {
  return (
    <footer className="flex flex-none flex-col gap-3 border-t border-separator bg-background px-5 py-3" aria-label={L.markTitle}>
      <RadioGroup name="outcome" defaultValue="failed" orientation="horizontal" className="flex flex-row items-center gap-5">
        <Label className="text-caption text-muted">{L.markTitle}</Label>
        {(["done", "failed"] as const).map((o) => (
          <Radio key={o} value={o}>
            <Radio.Content>
              <Radio.Control>
                <Radio.Indicator />
              </Radio.Control>
              <span className="text-ui">{labelOf(`task.${o}`)}</span>
            </Radio.Content>
          </Radio>
        ))}
      </RadioGroup>
      <div className="flex items-center gap-2">
        <Input aria-label={L.markNoteLabel} placeholder={L.markNotePlaceholder} className="min-w-0 flex-1" />
        <Button variant="tertiary" onPress={onCancel}>
          {L.cancel}
        </Button>
        <Button variant="primary" onPress={() => (location.search = "?state=marked")}>
          {L.markApply}
        </Button>
      </div>
    </footer>
  );
}

function Unknown() {
  const [mark, setMark] = useState(state === "mark");
  const [redispatch, setRedispatch] = useState(state === "redispatch");
  const marked = state === "marked";
  const files = v.files as [string, number, number][];
  const add = files.reduce((a, f) => a + f[1], 0);
  const del = files.reduce((a, f) => a + f[2], 0);

  const trailing = marked ? (
    <StatusIndicator status="task.failed" placement="label" />
  ) : (
    <StatusIndicator status="task.outcome_unknown" placement="label" since={minutesAgo(v.sinceMin)} reason={v.reason as never} />
  );

  const footer = marked ? null : mark ? (
    <MarkPanel onCancel={() => setMark(false)} />
  ) : (
    <footer className="flex flex-none items-center gap-2 border-t border-separator bg-background px-5 py-3">
      <p className="m-0 min-w-0 flex-1 text-ui text-muted">{L.never}</p>
      <Button variant="tertiary">
        <Icon name="file-clock" />
        {L.viewRecord}
      </Button>
      <Button variant="tertiary" onPress={() => setMark(true)}>
        {L.mark}
      </Button>
      <Button variant="tertiary" onPress={() => setRedispatch(true)}>
        <Icon name="rotate-ccw" />
        {L.redispatch}
      </Button>
    </footer>
  );

  return (
    <Frame nav="tasks" back={{ label: L.back, href: "lanes.html" }} title={v.change} trailing={trailing} footer={footer}>
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6 px-6 py-6">
        <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-caption text-muted">
          <span>{v.repo}</span>
          <span>{v.agent}</span>
          <span className="inline-flex items-center gap-1">
            <Icon name="git-branch" size={14} />
            <span className="font-mono">{v.branch}</span>
          </span>
          <span>{v.attempt}</span>
        </p>
        {marked ? (
          <div className="flex flex-col gap-1 rounded-xl bg-surface px-4 py-3 shadow-surface" role="status">
            <span className="flex items-center gap-2 text-ui">
              {L.markedBy}
              <StatusIndicator status="task.failed" placement="label" />
            </span>
            <span className="text-ui text-muted">{L.markedNote}</span>
          </div>
        ) : (
          <div className="flex items-center gap-2 px-1 text-ui">
            <StatusIndicator status="task.outcome_unknown" placement="row" reason={v.reason as never} />
          </div>
        )}
        <Section title={L.known}>
          <Rows>
            {v.known.map(([t, text], i) => (
              <li key={i} className="flex items-baseline gap-3 px-4 py-2.5 text-ui">
                <time className="w-11 flex-none text-caption text-muted tabular-nums">{t}</time>
                <span className="min-w-0">{text}</span>
              </li>
            ))}
          </Rows>
        </Section>
        <Section title={L.unknown}>
          <Rows>
            {v.unknown.map((text) => (
              <li key={text} className="flex items-baseline gap-3 px-4 py-2.5 text-ui">
                <span className="flex-none text-muted" aria-hidden="true">
                  ?
                </span>
                <span className="min-w-0">{text}</span>
              </li>
            ))}
          </Rows>
        </Section>
        <Section title={L.evidence} plain>
          <div className="grid grid-cols-1 gap-4">
            <div className="overflow-hidden rounded-xl bg-surface shadow-surface">
              <div className="flex items-baseline gap-2 px-4 pt-3 pb-1">
                <span className="text-caption font-medium text-muted">{L.worktree}</span>
                <span className="text-caption text-muted">
                  {files.length} 个文件 · <DiffStat add={add} del={del} />
                </span>
              </div>
              <Rows>
                {files.map(([p, a, d]) => (
                  <li key={p} className="flex items-center gap-3 px-4 py-2">
                    <Path value={p} className="min-w-0 flex-1" />
                    <DiffStat add={a} del={d} />
                  </li>
                ))}
              </Rows>
            </div>
            <div className="overflow-hidden rounded-xl bg-surface shadow-surface">
              <div className="px-4 pt-3 pb-1 text-caption font-medium text-muted">{L.record}</div>
              <pre className="m-3 mt-1 overflow-x-auto rounded-lg bg-surface-secondary px-3 py-2 font-mono text-code">
                {v.record.map((l, i) => (
                  <div key={i}>{l}</div>
                ))}
              </pre>
            </div>
            <div className="flex items-center gap-3 rounded-xl bg-surface px-4 py-3 shadow-surface">
              <span className="text-caption font-medium text-muted">{L.verify}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-caption text-muted">{v.check.url}</span>
              <Button size="sm" variant="tertiary">
                <Icon name="external-link" />
                {v.check.label}
              </Button>
            </div>
          </div>
        </Section>
      </div>
      <RedispatchDialog open={redispatch} onOpenChange={setRedispatch} />
    </Frame>
  );
}

mount(Unknown);
