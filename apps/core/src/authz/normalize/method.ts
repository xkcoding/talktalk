// What a command's network request does (cross-review round 2 N2, round 3 F6/F7). A Codex network
// approval carries only the destination; when it comes with the command that opened the connection,
// the method is derived from that command by a closed curl grammar, and the files it sends are
// collected so classification sees them. A program other than curl, an option outside the grammar,
// or no URL leaves the method unknown, and an unknown method goes to the owner and is never grantable.
// Data, form and JSON options mean POST, an upload means PUT (curl's own defaults), `-X` overrides.

/** curl options that take no value and do not change the method. */
const FLAGS = new Set(["s", "S", "L", "f", "i", "k", "v"]);
const LONG_FLAGS = new Set([
  "--silent",
  "--show-error",
  "--location",
  "--fail",
  "--include",
  "--insecure",
  "--verbose",
  "--compressed",
]);
/** curl options that take a value: the method they imply (none, or a body method). */
const VALUED = new Map([
  ["X", "explicit"],
  ["H", "none"],
  ["A", "none"],
  ["e", "none"],
  ["m", "none"],
  ["d", "POST"],
  ["F", "POST"],
  ["T", "PUT"],
]);
const LONG_VALUED = new Map([
  ["--request", "X"],
  ["--header", "H"],
  ["--user-agent", "A"],
  ["--referer", "e"],
  ["--max-time", "m"],
  ["--connect-timeout", "m"],
  ["--data", "d"],
  ["--data-raw", "d"],
  ["--data-binary", "d"],
  ["--data-ascii", "d"],
  ["--data-urlencode", "d"],
  ["--json", "d"],
  ["--form", "F"],
  ["--upload-file", "T"],
]);
const SYSTEM_CURL = new Set(["curl", "/usr/bin/curl", "/usr/local/bin/curl", "/opt/homebrew/bin/curl"]);

interface State {
  explicit?: string;
  body?: string;
  head: boolean;
  urls: number;
  uploads: string[];
}

/** Apply one valued option's value. */
function valued(option: string, value: string, state: State): void {
  const effect = VALUED.get(option);
  if (effect === "explicit") state.explicit = value.toUpperCase();
  else if (effect === "PUT") {
    state.body = "PUT";
    state.uploads.push(value);
  } else if (effect === "POST") state.body ??= "POST";
}

/** One clustered short-option word (`-sSL`, `-sXPOST`); returns how many argv words it used, or 0. */
function shortCluster(word: string, next: string | undefined, state: State): number {
  for (let i = 1; i < word.length; i += 1) {
    const option = word.charAt(i);
    if (option === "I") state.head = true;
    else if (VALUED.has(option)) {
      const rest = word.slice(i + 1);
      if (rest !== "") {
        valued(option, rest, state);
        return 1;
      }
      if (next === undefined) return 0;
      valued(option, next, state);
      return 2;
    } else if (!FLAGS.has(option)) return 0;
  }
  return 1;
}

/** One long option word; returns how many argv words it used, or 0 when outside the grammar. */
function longOption(word: string, next: string | undefined, state: State): number {
  if (LONG_FLAGS.has(word)) return 1;
  if (word === "--head") {
    state.head = true;
    return 1;
  }
  const eq = word.indexOf("=");
  const name = eq === -1 ? word : word.slice(0, eq);
  const option = LONG_VALUED.get(name);
  if (option === undefined) return 0;
  if (eq !== -1) {
    valued(option, word.slice(eq + 1), state);
    return 1;
  }
  if (next === undefined) return 0;
  valued(option, next, state);
  return 2;
}

/**
 * Files an argument makes curl read, whatever the option (over-inclusive): `@file` (`-H @f`,
 * `-d @f`, `--json @f`), attached `-H@f`, `--header=@f`, and form fields `name=@f` / `name=<f`.
 */
function referencedFiles(argv: readonly string[]): string[] {
  const patterns = [/^@(.+)$/, /^-[A-Za-z]*@(.+)$/, /^--[\w-]+=@(.+)$/, /=[@<](.+)$/];
  return argv.slice(1).flatMap((arg) => {
    const match = patterns.map((pattern) => pattern.exec(arg)).find((found) => found !== null);
    return match?.[1] === undefined ? [] : [match[1]];
  });
}

export interface CommandRequest {
  /** Upper-cased, or absent when it cannot be established. */
  readonly method?: string;
  /** Files the command reads to send (headers, bodies, uploads), as written. */
  readonly files: readonly string[];
}

/** The method and sent files of a network command (curl only; anything else is unknown). */
export function commandRequest(argv: readonly string[]): CommandRequest {
  const files = referencedFiles(argv);
  if (!SYSTEM_CURL.has(argv[0] ?? "")) return { files };
  const state: State = { head: false, urls: 0, uploads: [] };
  let operands = false;
  for (let i = 1; i < argv.length;) {
    const word = argv[i] ?? "";
    const next = argv[i + 1];
    let used: number;
    if (operands || !word.startsWith("-") || word === "-") {
      state.urls += 1;
      used = 1;
    } else if (word === "--") {
      operands = true;
      used = 1;
    } else used = word.startsWith("--") ? longOption(word, next, state) : shortCluster(word, next, state);
    if (used === 0) return { files };
    i += used;
  }
  const all = [...files, ...state.uploads];
  if (state.urls === 0) return { files: all };
  // Round 4: a body with `-X GET`/`HEAD` is not a read; leave the method unknown (never grantable).
  if (state.body !== undefined && (state.explicit === "GET" || state.explicit === "HEAD")) return { files: all };
  return { method: state.explicit ?? state.body ?? (state.head ? "HEAD" : "GET"), files: all };
}
