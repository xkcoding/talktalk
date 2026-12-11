import {
  ICONS,
  ICON_SIZES,
  MORPHS,
  NODES,
  STROKE_PX,
  type IconName,
  type IconSize,
  type NodeName,
} from "../../../../design/system/icons.ts";

export { ICON_SIZES, MORPHS, NODES, STROKE_PX, type IconName, type IconSize, type NodeName };

export function isIconName(name: string): name is IconName {
  return Object.hasOwn(ICONS, name);
}
