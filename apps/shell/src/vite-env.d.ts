/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CATALOGUE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
