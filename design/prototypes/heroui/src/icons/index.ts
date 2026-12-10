/* UI icons: the only place an icon is drawn (lint rule icon-source). Source: system/icons.json → icons.ts. */
export { Icon, canMorph } from "./Icon";
export { DisclosureChevron } from "./DisclosureChevron";
export { MenuCheck } from "./MenuCheck";
export { useConfirm } from "./useConfirm";
export { ICONS, ICON_SIZES, LUCIDE_VERSION, MORPHS, STROKE_PX, type IconName, type IconSize } from "../../../../system/icons.ts";

import { ICONS, type IconName } from "../../../../system/icons.ts";
/** Narrow a name from data (e.g. a fixture step's `icon`) to an IconName; icons:check keeps fixtures in the list. */
export const iconName = (name: string): IconName => {
  if (!(name in ICONS)) throw new Error(`icon "${name}" is not in system/icons.json`);
  return name as IconName;
};
