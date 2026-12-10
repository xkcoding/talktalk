import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // shared/fixture.ts imports ../../screens/conversation/content.json
  server: { fs: { allow: ["..", "../../screens"] } },
  // Two pages: the conversation screen and the palette board.
  build: { rollupOptions: { input: { main: "index.html", board: "board.html" } } },
});
