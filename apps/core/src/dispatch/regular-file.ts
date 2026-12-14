import { type Stats, openSync, closeSync, fstatSync, constants, readFileSync } from "node:fs";
export function readRegular(file: string, stat: Stats) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = fstatSync(fd);
    if (!actual.isFile() || actual.dev !== stat.dev || actual.ino !== stat.ino) throw new Error("Unstable file");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
