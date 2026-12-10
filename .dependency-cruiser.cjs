// dependency-cruiser layer rules (ADR 0003 §2.1, §2.3).
// apps/shell reaches the core only through packages/protocol; apps/core never imports the shell.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "shell-reaches-core-only-via-protocol",
      comment:
        "The shell talks to the core through @talktalk/protocol (ADR 0003 §2.1). Move the shared type/schema into packages/protocol.",
      severity: "error",
      from: { path: "^apps/shell/" },
      to: { path: "^apps/core/" },
    },
    {
      name: "core-never-imports-shell",
      comment:
        "The core outlives the UI and never depends on it (ADR 0001 §1). Move the shared contract into packages/protocol.",
      severity: "error",
      from: { path: "^apps/core/" },
      to: { path: "^apps/shell/" },
    },
    {
      name: "packages-never-import-apps",
      comment: "Shared packages are below the apps. Invert the dependency: the app passes what the package needs.",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      name: "testkit-only-in-tests",
      comment:
        "@talktalk/testkit is test-only (isolation guards, fakes). Import it from *.test.ts files or other testkit modules only.",
      severity: "error",
      from: { path: "^(apps|packages)/", pathNot: ["^packages/testkit/", "\\.test\\.tsx?$"] },
      to: { path: "^packages/testkit/" },
    },
    {
      name: "no-circular",
      comment: "Circular dependencies make layering meaningless. Extract the shared part.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "not-to-unresolvable",
      comment: "This import does not resolve. Add the dependency to the package's package.json or fix the path.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: ["/fixtures/", "/dist/", "/src-tauri/"] },
    // TypeScript 7.0 has no compiler API that dependency-cruiser can use (it needs <7 or >=7.1),
    // so TypeScript sources are parsed with swc.
    parser: "swc",
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.base.json" },
    combinedDependencies: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      extensions: [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"],
    },
    builtInModules: { add: ["bun", "bun:test", "bun:sqlite", "bun:ffi"] },
  },
};
