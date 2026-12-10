import os, { homedir } from "node:os";
import path from "node:path";

export const settings = "~/.claude/settings.json"; /* bad */
export const codexHome = `${os.homedir()}/.codex/config.toml`; /* bad */
export const gemini = path.join(homedir(), ".gemini", "settings.json"); /* bad */
export const omp = path.join(os.homedir(), ".omp/agent"); /* bad */
export const support = "/Users/me/Library/Application Support/Cursor/User"; /* bad */
export const appSupport = path.join(os.homedir(), "Library", "Application Support", "Code"); /* bad */
