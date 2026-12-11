import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { Random } from "../kernel/ports.ts";
import { nativeBindIO } from "./bind-native.ts";
import { checkAncestors } from "./bind.ts";
import { newToken } from "./token.ts";

/** Atomic protected control-file authenticator, not a Keychain credential. Never log its return value. */
export class OwnerTokenFile {
  readonly #directory: string;
  readonly #uid: number;
  readonly #random: Random;
  readonly #io = nativeBindIO(() => {
    throw new Error("no_listener");
  });

  constructor(runDirectory: string, uid: number, random: Random) {
    this.#directory = runDirectory;
    this.#uid = uid;
    this.#random = random;
  }

  #checkDirectory(): void {
    checkAncestors(this.#io, this.#directory);
    for (const directory of [path.dirname(this.#directory), this.#directory]) {
      const entry = this.#io.entry(directory);
      if (entry?.kind !== "directory" || entry.uid !== this.#uid || entry.mode !== 0o700)
        throw new Error("unsafe_token_path");
    }
  }

  load(): string {
    this.#checkDirectory();
    const file = path.join(this.#directory, "owner.token");
    if (!this.#io.entry(file)) return this.#write(false);
    let fd: number | undefined;
    try {
      fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.uid !== this.#uid ||
        (stat.mode & 0o7777) !== 0o600 ||
        stat.nlink !== 1 ||
        stat.size !== 64
      )
        throw new Error("unsafe_token_path");
      const token = readFileSync(fd, "utf8");
      if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("unsafe_token_path");
      return token;
    } catch {
      throw new Error("unsafe_token_path");
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  /** Caller rotates Authenticator only after this durable replacement succeeds. */
  rotate(): string {
    this.load();
    return this.#write(true);
  }

  #write(replace: boolean): string {
    this.#checkDirectory();
    const token = newToken(this.#random);
    const file = path.join(this.#directory, "owner.token");
    const temporary = path.join(this.#directory, `.owner-${newToken(this.#random)}.tmp`);
    let fd: number | undefined;
    let created = false;
    try {
      fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      created = true;
      fchmodSync(fd, 0o600);
      writeFileSync(fd, token);
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      this.#checkDirectory();
      if (replace) renameSync(temporary, file);
      else {
        linkSync(temporary, file);
        unlinkSync(temporary);
      }
      created = false;
      const directory = openSync(this.#directory, constants.O_RDONLY);
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
      return token;
    } catch {
      throw new Error("token_write_failed");
    } finally {
      if (fd !== undefined) closeSync(fd);
      if (created) unlinkSync(temporary);
    }
  }
}
