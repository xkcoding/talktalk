import { location, type Detector, type Hit } from "./types.ts";
const testFile = /(?:^|\/)(?:tests?|__tests__|spec)\/|(?:^|\/)test_[^/]+|[._-](test|spec|tests)\.[^/]+$|Test\.java$/;
const skip =
  /\b(?:x(?:it|test|describe)\s*\(|(?:test|it|describe|suite)\s*\.\s*(?:skip|todo|only|skipIf)\b|pytest\.(?:mark\.)?skip|t\.Skip|@Disabled|@Ignore)|#\[ignore\]|@(?:Disabled|Ignore)/;
export const newTests: Detector = ({ files }) => files.filter((f) => f.added && testFile.test(f.path)).map(location);
export const tests: Detector = ({ files }) => {
  const hits: Hit[] = [];
  for (const file of files) {
    if (file.deleted && testFile.test(file.path)) hits.push(location(file));
    for (const { line, text, added } of file.lines) if (added && skip.test(text)) hits.push({ path: file.path, line });
  }
  return hits;
};
