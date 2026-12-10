import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // shared/fixture.ts imports ../../screens/conversation/content.json
  server: { fs: { allow: ["..", "../../screens"] } },
});
