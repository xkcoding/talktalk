import os from "node:os";
import path from "node:path";

export const projectSettings = ".claude/settings.json";
export const ours = path.join(os.homedir(), "Library", "Application Support", "talktalk");
export const own = "~/Library/Application Support/talktalk/core.sqlite";
export const config = path.join(os.homedir(), ".config", "talktalk");
