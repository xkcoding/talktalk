import type { ReactNode } from "react";

import { StatusNowProvider } from "../status/index.ts";
import { DEMO_NOW_MS } from "./demo/fixtures-tasks.ts";
import { LANE_DETAIL_STATES, LANES_BOARD_STATES, NEEDS_YOU_STATES } from "./demo/LaneSurfaces.tsx";
import { OUTCOME_UNKNOWN_STATES, REVIEW_STATES } from "./demo/ReviewSurfaces.tsx";
import { SETTINGS_STATES } from "./demo/SettingsSurfaces.tsx";
import type { WorkSurfaceId, WorkSurfaceStateId } from "./work-surface-states.ts";

// One renderer per declared state: the Record types make a state added to `work-surface-states.ts`
// without a renderer a type error.
const RENDERERS: { readonly [S in WorkSurfaceId]: Record<WorkSurfaceStateId<S>, () => ReactNode> } = {
  "lanes-board": LANES_BOARD_STATES,
  "lane-detail": LANE_DETAIL_STATES,
  "needs-you": NEEDS_YOU_STATES,
  review: REVIEW_STATES,
  "outcome-unknown": OUTCOME_UNKNOWN_STATES,
  settings: SETTINGS_STATES,
};

function isWorkSurfaceId(value: string): value is WorkSurfaceId {
  return Object.hasOwn(RENDERERS, value);
}

function renderSurface(surface: string, state: string): ReactNode {
  if (!isWorkSurfaceId(surface)) return null;
  const table: Readonly<Record<string, () => ReactNode>> = RENDERERS[surface];
  return Object.hasOwn(table, state) ? (table[state]?.() ?? null) : null;
}

/** Dev/test-only catalogue page: `?demo=surface&surface=<design/screens dir>&state=<spec state>`. */
export function WorkSurfacesDemo() {
  const params = new URLSearchParams(window.location.search);
  const surface = params.get("surface") ?? "lanes-board";
  const state = params.get("state") ?? "ready";

  return (
    <StatusNowProvider value={() => DEMO_NOW_MS}>
      <main
        data-testid="work-surface-stage"
        data-surface={surface}
        data-state={state}
        className="bg-background text-foreground min-h-screen p-6"
      >
        <div className="mx-auto max-w-4xl">{renderSurface(surface, state)}</div>
      </main>
    </StatusNowProvider>
  );
}
