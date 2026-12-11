import { StaticGlyph } from "../icons/MorphGlyph.tsx";
import { KINDS, MOTIONS, type KindId } from "./registry.ts";

import "./status.css";

const KIND_IDS: readonly KindId[] = [
  "needs_owner",
  "unknown",
  "error",
  "warning",
  "active",
  "queued",
  "success",
  "ended",
  "idle",
];

export function KindLegend() {
  return (
    <ul className="kind-legend" aria-label="状态种类">
      {KIND_IDS.map((id) => {
        const kind = KINDS[id];
        return (
          <li key={id} className="kind-legend__item" data-kind={id}>
            <span style={{ color: `var(${kind.cssVar})` }} className="text-ui">
              {kind.glyph !== null ? <StaticGlyph name={kind.glyph} size={16} /> : "—"}
            </span>
            <span
              className="flex flex-col"
              title={`${MOTIONS[kind.motion].motion}（减少动态效果：${MOTIONS[kind.motion].reduced}）`}
            >
              <span className="text-ui">
                <span className="font-mono font-medium" style={{ color: `var(${kind.cssVar})` }}>
                  {id}
                </span>
                <span className="text-muted"> · 优先级 {kind.priority}</span>
              </span>
              <span className="text-caption text-muted">{kind.role}</span>
              <span className="text-caption text-muted font-mono">
                <span className="whitespace-nowrap">{kind.cssVar}</span> →{" "}
                <span className="whitespace-nowrap">{kind.token}</span>
              </span>
              <span className="text-caption text-muted font-mono">
                {kind.glyph ?? "—"} · {kind.motion}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
