import { isDefinition } from "../default-checks.ts";
import { location, type Detector } from "./types.ts";
export const definitions: Detector = ({ files, runnerInputs, definitions: patterns = [] }) => {
  const globs = patterns.map((g) => new Bun.Glob(g));
  return files
    .filter(
      (f) => isDefinition(f.path) || runnerInputs?.has(f.path.toLowerCase()) || globs.some((g) => g.match(f.path)),
    )
    .map(location);
};
