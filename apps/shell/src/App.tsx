import { lazy, Suspense, useEffect, useState } from "react";

import { AppFrame, createModuleRegistry } from "./app/index.ts";

const CataloguePreview =
  import.meta.env["VITE_CATALOGUE"] === "1"
    ? lazy(async () => {
        const mod = await import("./status/MotionPreview.tsx");
        return { default: mod.MotionPreview };
      })
    : null;

const DevFrameDemo =
  import.meta.env["VITE_CATALOGUE"] === "1"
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

  if (CataloguePreview !== null && window.location.pathname === "/states") {
    return (
      <main className="bg-background text-foreground min-h-screen">
        <Suspense fallback={null}>
          <CataloguePreview />
        </Suspense>
      </main>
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

  return <AppFrame registry={registry} />;
}
