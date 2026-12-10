/* D1 · Lanes board (design/screens/lanes-board/spec.md). Every running, queued and waiting task in one list,
 * needs-you first; each row shows one derived state (StatusIndicator `row`: glyph + word + reason + elapsed).
 * `?state=ready|first-use|empty|loading|offline|error`. */
import { Button, Skeleton, Tooltip } from "@heroui/react";
import board from "../../../../screens/lanes-board/content.json";
import { RiskChip, StatusCapsule, StatusIndicator, aggregate, counter, labelOf, reasonOf, type AnyStatusKey, type RiskId } from "../status";
import { CoreBanner, Frame, Poem, Rows, Section, laneKey, minutesAgo, mount, needsRank, needsYou, pickState } from "./common";
import { specOf } from "../status/StatusIndicator";
import { KINDS } from "../../../../system/status.ts";

const STATES = ["ready", "first-use", "empty", "loading", "offline", "error"] as const;
type State = (typeof STATES)[number];
const state = pickState<State>(STATES, "ready");

type Lane = (typeof board.lanes)[number] & { reason?: string; approval?: { command: string; risk: string }; question?: string; action?: string; href?: string; sinceMin?: number; ended?: string; started?: string; note?: string };
const lanes = board.lanes as Lane[];
const TERMINAL = ["task.done", "task.failed", "task.cancelled"];
const priority = (l: Lane) => KINDS[specOf(laneKey(l)).kind].priority;
/** Needs-you first; inside a group by kind priority, then the longest wait first. */
const byPriority = (a: Lane, b: Lane) => priority(a) - priority(b) || (b.sinceMin ?? 0) - (a.sinceMin ?? 0);

function groupsFor(s: State) {
  const live = s === "empty" || s === "first-use" ? [] : lanes.filter((l) => !TERMINAL.includes(l.state));
  const ended = s === "first-use" ? [] : lanes.filter((l) => TERMINAL.includes(l.state));
  return {
    needs: live.filter(needsYou).sort((a, b) => needsRank(a) - needsRank(b) || (b.sinceMin ?? 0) - (a.sinceMin ?? 0)),
    active: live.filter((l) => !needsYou(l) && l.state !== "task.queued").sort(byPriority),
    queued: live.filter((l) => l.state === "task.queued"),
    ended,
  };
}

function LaneRow({ l, inactive }: { l: Lane; inactive?: boolean }) {
  const key = laneKey(l);
  const aria = [l.id, labelOf(key), l.reason ? reasonOf(l.reason) : "", l.agent].filter(Boolean).join("，");
  return (
    <li className="flex items-center gap-3 px-4 py-3" data-lane={l.id} data-status-key={key} aria-label={aria}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-ui font-medium">{l.id}</span>
          <span className="flex-none text-caption text-muted">
            {l.repo} · {l.agent}
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-2 text-caption text-muted">
          <StatusIndicator status={key} placement="row" since={l.sinceMin !== undefined ? minutesAgo(l.sinceMin) : undefined} reason={l.reason as never} />
          {l.note && <span className="min-w-0 truncate">· {l.note}</span>}
        </div>
        {l.approval && (
          <div className="flex min-w-0 items-center gap-2">
            <code className="min-w-0 truncate rounded-md bg-surface-secondary px-1.5 py-0.5 font-mono text-code" title={l.approval.command}>
              {l.approval.command}
            </code>
            <RiskChip risk={l.approval.risk as RiskId} />
          </div>
        )}
        {l.question && <p className="m-0 min-w-0 truncate text-ui">{l.question}</p>}
      </div>
      <time className="w-[44px] flex-none text-right text-caption text-muted tabular-nums">{l.ended ?? l.started}</time>
      <div className="flex w-[72px] flex-none justify-end">
        {l.action &&
          (inactive ? (
            <Tooltip delay={200}>
              {/* inactive but focusable (states.md §2): the reason is in the tooltip */}
              <Button size="sm" variant="tertiary" aria-disabled="true" className="opacity-50" aria-label={`${l.action}，${board.offline.inactive}`}>
                {l.action}
              </Button>
              <Tooltip.Content>{board.offline.inactive}</Tooltip.Content>
            </Tooltip>
          ) : (
            <Button size="sm" variant="tertiary" onPress={() => l.href && (location.href = l.href)}>
              {l.action}
            </Button>
          ))}
      </div>
    </li>
  );
}

function SkeletonRows({ n }: { n: number }) {
  return (
    <Rows>
      {Array.from({ length: n }, (_, i) => (
        <li key={i} className="flex items-center gap-3 px-4 py-3.5">
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-[38%] rounded-md" />
            <Skeleton className="h-3 w-[56%] rounded-md" />
          </div>
          <Skeleton className="h-7 w-[60px] rounded-lg" />
        </li>
      ))}
    </Rows>
  );
}

function Board() {
  const g = groupsFor(state);
  const offline = state === "offline";
  const liveKeys = [...g.needs, ...g.active, ...g.queued].map(laneKey) as AnyStatusKey[];
  const showCapsule = (state === "ready" || offline) && liveKeys.length > 0;
  const top = aggregate(liveKeys); // first of the highest kind: the needs group is first, ordered by needsRank
  const counts = [g.needs.length && `${g.needs.length} 项${board.groups.needs}`, g.active.length && `${g.active.length} 项${board.groups.active}`, g.queued.length && `${g.queued.length} 项${board.groups.queued}`].filter(Boolean).join(" · ");

  const trailing = showCapsule && (
    <Tooltip delay={200}>
      <Tooltip.Trigger aria-label={[counter("tasks", liveKeys.length), top ? labelOf(top) : ""].join("，")}>
        <StatusCapsule statuses={liveKeys} counter="tasks" />
      </Tooltip.Trigger>
      <Tooltip.Content>{counts}</Tooltip.Content>
    </Tooltip>
  );

  return (
    <Frame nav="tasks" title={board.title} trailing={trailing} offline={offline} banner={offline && <CoreBanner asOf={board.asOf} action={board.offline.action} />}>
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-6 px-6 py-6">
        {state === "first-use" && <Poem text={board.emptyLine.text} source={board.emptyLine.source} />}
        {state === "empty" && <Poem text={board.emptyLine.text} source={board.emptyLine.source} />}
        {state === "error" && (
          <div role="alert" className="flex flex-col items-start gap-3 rounded-xl bg-surface px-5 py-4 shadow-surface">
            <p className="m-0 text-ui">{board.error.text}</p>
            <p className="m-0 text-ui text-muted">{board.error.next}</p>
            <Button size="sm" variant="tertiary">
              {board.error.action}
            </Button>
          </div>
        )}
        {state === "loading" && (
          <>
            <Section title={board.groups.needs}>
              <SkeletonRows n={3} />
            </Section>
            <Section title={board.groups.active}>
              <SkeletonRows n={3} />
            </Section>
          </>
        )}
        {(state === "ready" || offline) && (
          <>
            {counts && <p className="m-0 px-1 text-ui text-muted">{counts}</p>}
            {g.needs.length > 0 && (
              <Section title={board.groups.needs}>
                <Rows>
                  {g.needs.map((l) => (
                    <LaneRow key={l.id} l={l} inactive={offline} />
                  ))}
                </Rows>
              </Section>
            )}
            {g.active.length > 0 && (
              <Section title={board.groups.active}>
                <Rows>
                  {g.active.map((l) => (
                    <LaneRow key={l.id} l={l} inactive={offline} />
                  ))}
                </Rows>
              </Section>
            )}
            {g.queued.length > 0 && (
              <Section title={board.groups.queued}>
                <Rows>
                  {g.queued.map((l) => (
                    <LaneRow key={l.id} l={l} inactive={offline} />
                  ))}
                </Rows>
              </Section>
            )}
          </>
        )}
        {(state === "ready" || state === "empty" || offline) && g.ended.length > 0 && (
          <Section title={board.groups.ended}>
            <Rows>
              {g.ended.map((l) => (
                <LaneRow key={l.id} l={l} inactive={offline} />
              ))}
            </Rows>
          </Section>
        )}
      </div>
    </Frame>
  );
}

mount(Board);
