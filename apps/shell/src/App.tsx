import { useEffect } from "react";

import { ICONS } from "./icons/registry.ts";
import { STATUS } from "./status/registry.ts";
import { durations } from "./theme/motion.ts";

// Shell root wired to generated design outputs; frame and screens land in tasks 5.x–6.x.
export function App() {
  useEffect(() => {
    document.documentElement.dataset["ready"] = "true";
  }, []);

  return (
    <main
      className="bg-background text-foreground min-h-screen"
      data-icon-count={Object.keys(ICONS).length}
      data-status-count={Object.keys(STATUS).length}
      data-motion-fast={durations.fast}
    />
  );
}
