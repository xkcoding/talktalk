import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import { applyMotion, applyTheme, resolveInitialMotion, resolveInitialScheme } from "./theme/motion.ts";

import "./theme/index.css";

const prefersDark =
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
applyTheme(document.documentElement, resolveInitialScheme(window.location.search, prefersDark));
applyMotion(document.documentElement, resolveInitialMotion(window.location.search));

const container = document.getElementById("root");
if (container === null) {
  throw new Error("index.html is missing the #root element");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
