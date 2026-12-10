/* Kinds legend for the state catalogue: glyph and colour per kind, its colour role, token, priority and motion. */
import { KINDS, MOTIONS, type KindId } from "../../../../system/status.ts";
import { StaticGlyph } from "./Glyph";
import "./status.css";

export function KindLegend() {
  return (
    <ul className="kind-legend" aria-label="状态种类">
      {(Object.keys(KINDS) as KindId[]).map((id) => {
        const k = KINDS[id];
        return (
          <li key={id} className="kind-legend__item" data-kind={id}>
            <span style={{ color: `var(${k.cssVar})` }} className="text-ui">
              {k.glyph ? <StaticGlyph name={k.glyph} size={16} /> : "—"}
            </span>
            <span className="flex flex-col" title={`${MOTIONS[k.motion].motion}（减少动态效果：${MOTIONS[k.motion].reduced}）`}>
              <span className="text-ui">
                <span className="font-mono font-medium" style={{ color: `var(${k.cssVar})` }}>
                  {id}
                </span>
                <span className="text-muted"> · 优先级 {k.priority}</span>
              </span>
              <span className="text-caption text-muted">{k.role}</span>
              <span className="font-mono text-caption text-muted">
                <span className="whitespace-nowrap">{k.cssVar}</span> → <span className="whitespace-nowrap">{k.token}</span>
              </span>
              <span className="font-mono text-caption text-muted">
                {k.glyph ?? "—"} · {k.motion}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
