import { lazy, Suspense, useEffect, useState } from "react";

import { AppFrame, createModuleRegistry } from "./app/index.ts";

const DevStateCatalogue =
  import.meta.env.VITE_CATALOGUE === "1"
    ? lazy(async () => {
        const mod = await import("./status/StateCatalogue.tsx");
        return { default: mod.StateCatalogue };
      })
    : null;

const DevFrameDemo =
  import.meta.env.VITE_CATALOGUE === "1"
    ? lazy(async () => {
        const mod = await import("./app/FrameDemo.tsx");
        return { default: mod.FrameDemo };
      })
    : null;

export function App() {
  const [registry] = useState(() => createModuleRegistry());

  useEffect(() => {
    document.documentElement.dataset["ready"] = "true";
  }, []);

  if (import.meta.env.VITE_CATALOGUE === "1") {
    if (DevStateCatalogue !== null && window.location.pathname === "/states") {
      return (
        <div className="bg-background text-foreground min-h-screen">
          <Suspense fallback={null}>
            <DevStateCatalogue />
          </Suspense>
        </div>
      );
    }

    const demo = new URLSearchParams(window.location.search).get("demo");
    if (DevFrameDemo !== null && demo !== null) {
      return (
        <Suspense fallback={null}>
          <DevFrameDemo mode={demo} />
        </Suspense>
      );
    }
  }

  return <AppFrame registry={registry} />;
}
