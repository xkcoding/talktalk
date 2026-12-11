import { useEffect, useRef, useState } from "react";

import { MORPHS, type IconName } from "./registry.ts";

export function useConfirm(
  rest: IconName,
  done: IconName,
): { readonly icon: IconName; readonly confirmed: boolean; readonly confirm: () => void } {
  const pair = MORPHS.find((m) => m.a === rest && m.b === done && m.direction === "->");
  if (pair === undefined || !("revertMs" in pair)) {
    throw new Error(`icons.json declares no reverting morph ${rest} -> ${done}`);
  }
  const revertMs = pair.revertMs;
  const [confirmed, setConfirmed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    },
    [],
  );

  const confirm = (): void => {
    setConfirmed(true);
    if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setConfirmed(false), revertMs);
  };

  return { icon: confirmed ? done : rest, confirmed, confirm };
}
