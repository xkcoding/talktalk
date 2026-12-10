/* Selected-item check for HeroUI Dropdown items: Lucide `check` via <Icon> instead of HeroUI's built-in checkmark. */
import { Dropdown } from "@heroui/react";
import { Icon } from "./Icon";

export function MenuCheck() {
  return <Dropdown.ItemIndicator>{({ isSelected }) => (isSelected ? <Icon name="check" size={14} /> : null)}</Dropdown.ItemIndicator>;
}
