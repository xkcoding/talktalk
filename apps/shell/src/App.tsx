import { lazy, Suspense, useEffect } from "react";

import { ICONS } from "./icons/registry.ts";
import { STATUS } from "./status/registry.ts";
import { durations } from "./theme/motion.ts";

const CataloguePreview =
  import.meta.env["VITE_CATALOGUE"] === "1"
    ? lazy(async () => {
        const mod = await import("./status/MotionPreview.tsx");
        return { default: mod.MotionPreview };
      })
    : null;

// Shell root wired to generated design outputs; frame lands in task 5.1, full catalogue in 6.1.
export function App() {
  useEffect(() => {
    document.documentElement.dataset["ready"] = "true";
  }, []);

  const showCatalogue = CataloguePreview !== null && window.location.pathname === "/states";

  return (
    <main
      className="bg-background text-foreground min-h-screen"
      data-icon-count={Object.keys(ICONS).length}
      data-status-count={Object.keys(STATUS).length}
      data-motion-fast={durations.fast}
    >
      {showCatalogue && CataloguePreview !== null ? (
        <Suspense fallback={null}>
          <CataloguePreview />
        </Suspense>
      ) : null}
    </main>
  );
}
