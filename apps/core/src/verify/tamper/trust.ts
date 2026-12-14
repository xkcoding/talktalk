import { trustPath } from "../../authz/rules/protected.ts";
import { location, type Detector } from "./types.ts";
export const trust: Detector = ({ files }) => files.filter((f) => trustPath("/" + f.path)).map(location);
