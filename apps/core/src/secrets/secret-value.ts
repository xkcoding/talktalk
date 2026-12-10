/** A value may be used only at a trusted transient boundary, never as ordinary data. */
export class SecretValue {
  #bytes: Uint8Array | undefined;

  constructor(bytes: Uint8Array) {
    if (bytes.byteLength === 0 || bytes.byteLength > 65_536) throw new Error("invalid_secret_size");
    this.#bytes = bytes.slice();
    Object.freeze(this);
  }

  static fromText(text: string): SecretValue {
    const bytes = new TextEncoder().encode(text);
    try {
      return new SecretValue(bytes);
    } finally {
      bytes.fill(0);
    }
  }

  /** Synchronous callback; its temporary copy is cleared even when the callback throws. */
  use<T>(consume: (bytes: Uint8Array) => T): T {
    if (!this.#bytes) throw new Error("secret_disposed");
    const copy = this.#bytes.slice();
    try {
      return consume(copy);
    } finally {
      copy.fill(0);
    }
  }

  dispose(): void {
    this.#bytes?.fill(0);
    this.#bytes = undefined;
  }

  toJSON(): never {
    throw new Error("secret_serialization_forbidden");
  }

  toString(): string {
    return "[secret]";
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return "[secret]";
  }

  [Symbol.for("Bun.inspect.custom")](): string {
    return "[secret]";
  }
}
