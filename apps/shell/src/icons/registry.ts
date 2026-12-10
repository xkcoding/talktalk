import {
  ICONS,
  ICON_SIZES,
  LUCIDE_VERSION,
  MORPHS,
  NODES,
  STROKE_PX,
  type IconName,
  type IconNode,
  type IconSize,
  type NodeName,
} from "../../../../design/system/icons.ts";

export {
  ICONS,
  ICON_SIZES,
  LUCIDE_VERSION,
  MORPHS,
  NODES,
  STROKE_PX,
  type IconName,
  type IconNode,
  type IconSize,
  type NodeName,
};

export function isIconName(name: string): name is IconName {
  return Object.hasOwn(ICONS, name);
}
