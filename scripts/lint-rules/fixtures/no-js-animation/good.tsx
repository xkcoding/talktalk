import { springs } from "./tokens";

export function Panel(element: HTMLElement, morphTo: (el: HTMLElement, spring: unknown) => void) {
  element.animate([{ transform: "translateY(8px)", opacity: 0 }, { transform: "none", opacity: 1 }], 200);
  morphTo(element, { stiffness: springs.icon.stiffness });
  const style = { transition: "transform 200ms var(--ease-spring), opacity 200ms" };
  return <div className="transition-transform duration-200" style={style} />;
}
