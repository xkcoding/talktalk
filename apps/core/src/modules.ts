import type { BuildModules } from "./daemon/module.ts";

// C16 owns the slice's module list.
export const buildModules: BuildModules = () => ({ modules: [] });
