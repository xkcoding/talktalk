/* Expand / collapse chevron for HeroUI Disclosure and Accordion triggers. Replaces their Indicator (HeroUI's own
 * chevron, rotated by CSS) with <Icon>: chevron-down ↔ chevron-up, a declared morph pair (icons.json).
 * Reads the open state from React Aria's DisclosureStateContext, which HeroUI's Disclosure / Accordion.Item provide. */
import { use } from "react";
import { DisclosureStateContext } from "react-aria-components/Disclosure";
import { Icon } from "./Icon";

export function DisclosureChevron() {
  const state = use(DisclosureStateContext);
  return <Icon name={state?.isExpanded ? "chevron-up" : "chevron-down"} />;
}
