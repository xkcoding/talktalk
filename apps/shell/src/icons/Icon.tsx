import { MorphGlyph } from "./MorphGlyph.tsx";
import { MORPHS, type IconName, type IconSize, type NodeName } from "./registry.ts";

/** Whether a change from -> to is a declared morph ("<->" both ways, "->" only a -> b). */
export function canMorph(from: NodeName, to: NodeName): boolean {
  return MORPHS.some((m) => (m.a === from && m.b === to) || (m.direction === "<->" && m.a === to && m.b === from));
}

export interface IconProps {
  readonly name: IconName;
  readonly size?: IconSize;
}

export function Icon({ name, size = 16 }: IconProps) {
  return <MorphGlyph name={name} size={size} canMorph={canMorph} className="icon" tag={name} />;
}
