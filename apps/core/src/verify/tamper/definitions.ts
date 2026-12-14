import { definitionFiles } from "../default-checks.ts";
import { location, type Detector } from "./types.ts";
export const definitions: Detector = ({ files, definitions: patterns = [] }) => {
  const globs = patterns.map((g) => new Bun.Glob(g));
  return files.filter((f) => definitionFiles.includes(f.path) || globs.some((g) => g.match(f.path))).map(location);
};
