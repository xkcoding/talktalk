// The one list of C14 work-surface states. The catalogue demo renders exactly these, the baseline and
// contrast specs walk them, and `checklist-evidence.test.ts` checks them against the `## States`
// table of each `design/screens/<surface>/spec.md` and against the committed baseline images.

/** A state the product draws. `id` is the demo `?state=` value and the baseline file stem. */
interface DrawnState {
  readonly id: string;
  /** The spec's `?state=` name when it differs from `id` (approval-card predates the registry words). */
  readonly specState?: string;
  /** Set when the spec's States table does not list this state: the task or rule that adds it. */
  readonly extra?: string;
}

/** A spec state the product does not draw, with the reason. */
interface DeferredState {
  readonly specState: string;
  readonly reason: string;
}

interface WorkSurfaceEntry {
  /** The `design/screens/<surface>/` directory. */
  readonly surface: string;
  /** Which catalogue page renders it: the approval demo (task 1.7) or the work-surfaces demo. */
  readonly harness: "approval" | "surface";
  /** Baseline file stem prefix: `<prefix>-<state>-<variant>.png`. */
  readonly baselinePrefix: string;
  readonly states: readonly DrawnState[];
  readonly deferred: readonly DeferredState[];
}

export const WORK_SURFACE_VARIANTS = [
  { suffix: "light", scheme: "light", reduced: false },
  { suffix: "dark", scheme: "dark", reduced: false },
  { suffix: "reduced-light", scheme: "light", reduced: true },
] as const;

export const WORK_SURFACES = [
  {
    surface: "approval-card",
    harness: "approval",
    baselinePrefix: "approval",
    states: [
      { id: "pending" },
      { id: "pending-expanded" },
      { id: "sending", specState: "approving" },
      { id: "sending-slow", extra: "1.3: the 15 s acknowledgement label (states.md §4)" },
      { id: "allowed_once", specState: "approved" },
      { id: "allowed_for_task", extra: "1.1: registry state approval.allowed_for_task" },
      { id: "denied" },
      { id: "expired" },
      { id: "superseded", extra: "1.1: registry state approval.superseded" },
      { id: "delivery_failed", specState: "failed" },
      { id: "tier3", extra: "1.2: tier 3 has no allow-for-task (INV-SURFACE-002)" },
      { id: "queued" },
      { id: "stale", extra: "1.4: core not connected, actions aria-disabled" },
    ],
    deferred: [],
  },
  {
    surface: "lanes-board",
    harness: "surface",
    baselinePrefix: "lanes-board",
    states: [
      { id: "ready" },
      { id: "first-use" },
      { id: "empty" },
      { id: "loading" },
      { id: "offline" },
      { id: "error" },
      { id: "dispatch", extra: "2.3: dispatch sheet with preflight, coverage gaps and credential names" },
    ],
    deferred: [],
  },
  {
    surface: "lane-detail",
    harness: "surface",
    baselinePrefix: "lane-detail",
    states: [
      { id: "question" },
      { id: "answered" },
      { id: "approval" },
      { id: "running" },
      { id: "failed", extra: "2.6: failed task with the terminal card and 重试" },
    ],
    deferred: [],
  },
  {
    surface: "needs-you",
    harness: "surface",
    baselinePrefix: "needs-you",
    states: [{ id: "ready" }, { id: "answered" }, { id: "empty" }, { id: "offline" }],
    deferred: [],
  },
  {
    surface: "review",
    harness: "surface",
    baselinePrefix: "review",
    states: [
      { id: "verifying" },
      { id: "review" },
      { id: "send-back" },
      { id: "discard" },
      { id: "finalizing" },
      { id: "awaiting-merge" },
      { id: "ci-failed" },
      { id: "failed" },
      { id: "stale" },
      { id: "merge-conflict", extra: "5.1: target moved with a conflict (G-2), spec says specified, not drawn" },
      { id: "done", extra: "5.1: merged and cleaned (task.done)" },
    ],
    deferred: [],
  },
  {
    surface: "outcome-unknown",
    harness: "surface",
    baselinePrefix: "outcome-unknown",
    states: [
      { id: "unknown" },
      { id: "mark" },
      { id: "redispatch" },
      { id: "archive" },
      { id: "lane-host-lost", extra: "5.2: reason lane_host_lost" },
    ],
    deferred: [
      {
        specState: "marked",
        reason:
          "After 标记 the core moves the task to done or failed and the shell shows that state's view; " +
          "UnknownOutcomeView only renders task.outcome_unknown and has no marked receipt yet.",
      },
    ],
  },
  {
    surface: "settings",
    harness: "surface",
    baselinePrefix: "settings",
    states: [
      { id: "agents" },
      { id: "agent-untested" },
      { id: "agent-not-installed" },
      { id: "templates" },
      { id: "templates-empty" },
      { id: "template-inject", extra: "6.2: credential injection confirmation" },
      { id: "credentials" },
      { id: "credentials-denied" },
      { id: "credential-enter" },
      { id: "credential-remove" },
      { id: "credentials-empty" },
    ],
    deferred: [],
  },
] as const satisfies readonly WorkSurfaceEntry[];

type Entry = (typeof WORK_SURFACES)[number];
type SurfaceHarnessEntry = Extract<Entry, { readonly harness: "surface" }>;

export type WorkSurfaceId = SurfaceHarnessEntry["surface"];
export type WorkSurfaceStateId<S extends WorkSurfaceId> = Extract<
  SurfaceHarnessEntry,
  { readonly surface: S }
>["states"][number]["id"];

/** Surfaces rendered by the work-surfaces demo (`?demo=surface`). */
export const DEMO_SURFACES: readonly SurfaceHarnessEntry[] = WORK_SURFACES.filter(
  (entry): entry is SurfaceHarnessEntry => entry.harness === "surface",
);

/** States of one surface, in table order. */
export function statesOf(surface: string): readonly string[] {
  const entry = WORK_SURFACES.find((e) => e.surface === surface);
  return entry === undefined ? [] : entry.states.map((s) => s.id);
}

/**
 * Baseline file name as Playwright writes it: `toHaveScreenshot` replaces characters such as `_`
 * with `-` in the stem, so `allowed_once` lands as `approval-allowed-once-light.png`.
 */
export function baselineFileName(prefix: string, state: string, variantSuffix: string): string {
  return `${`${prefix}-${state}-${variantSuffix}`.replace(/[^A-Za-z0-9.-]+/g, "-")}.png`;
}
