/* Icon — the only way a UI icon is drawn (ADR 0002 §2.4: morphicons + Lucide; lint rule icon-source).
 * Glyph data: system/icons.ts NODES (generated from system/icons.json, Lucide copied from the pinned package).
 * Built on the status MorphGlyph: one persistent <path>. When `name` changes between a DECLARED morph pair
 * (icons.json `morphs`) it morphs (morphicons, iconMorph spring from motion.json, settles ≤ 400 ms; reduced motion
 * jumps); any other change swaps without a morph. No colour or className props: the glyph paints with currentColor,
 * so it takes the colour of the text around it. Sizes are the icons.json tokens (14 / 16 / 20); the stroke renders
 * STROKE_PX at every size. Decorative (aria-hidden): the control that holds it carries the label. */
import { MorphGlyph } from "../status/Glyph";
import { MORPHS, type IconName, type IconSize, type NodeName } from "../../../../system/icons.ts";

/** Whether a change from → to is a declared morph ("<->" both ways, "->" only a → b). */
export function canMorph(from: NodeName, to: NodeName): boolean {
  return MORPHS.some((m) => (m.a === from && m.b === to) || (m.direction === "<->" && m.a === to && m.b === from));
}

export function Icon({ name, size = 16 }: { name: IconName; size?: IconSize }) {
  return <MorphGlyph name={name} size={size} canMorph={canMorph} className="icon" tag={name} />;
}
