/* A one-way confirmation morph that reverts on a timer, e.g. copy → check for revertMs (icons.json; states.md §4:
 * a transient success confirmation stays 1.5 s). The revert is not a declared morph, so it swaps. */
import { useEffect, useRef, useState } from "react";
import { MORPHS, type IconName } from "../../../../system/icons.ts";

export function useConfirm(rest: IconName, done: IconName): { icon: IconName; confirmed: boolean; confirm: () => void } {
  const pair = MORPHS.find((m) => m.a === rest && m.b === done && m.direction === "->");
  if (!pair || !("revertMs" in pair)) throw new Error(`icons.json declares no reverting morph ${rest} -> ${done}`);
  const [confirmed, setConfirmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const confirm = () => {
    setConfirmed(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setConfirmed(false), pair.revertMs);
  };
  return { icon: confirmed ? done : rest, confirmed, confirm };
}
