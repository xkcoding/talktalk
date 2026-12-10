import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // shared/fixture.ts imports ../../screens/conversation/content.json; the status registry and motion tokens
  // live in ../../system; morphicons resolves from design/node_modules (pinned in design/package.json).
  server: { fs: { allow: ["..", "../../screens", "../../system", "../../node_modules"] } },
  // Pages: the conversation screen, the palette board, the state catalogue, the icon catalogue, and the D1 screens
  // (lanes board, needs-you, lane detail, review / acceptance, outcome unknown, settings).
  build: {
    rollupOptions: {
      input: { main: "index.html", board: "board.html", states: "states.html", icons: "icons.html", lanes: "lanes.html", review: "review.html", unknown: "unknown.html", settings: "settings.html", needs: "needs.html", lane: "lane.html" },
    },
  },
});
