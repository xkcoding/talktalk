# Design: lane-host-sandbox

## Context

See `proposal.md` for motivation. The architecture is fixed by `docs/architecture/overview.md` §2.6.1 (lane host), §2.6.2 (lane sandbox and owner channel), §2.6.3 (fencing), §2.14 (endpoints), §4.2 (`tt`), §8.2 (restart recovery) and §8.5 (faults); this design records how the `lane-host` capability realizes them, with the rules measured by spike S4 (`spikes/s4-sandboxed-codex/REPORT.md`, 2026-12-10, macOS 26.7.3, codex-cli 0.173.0, verdict PASS).

Constraints:
- One binary: `apps/core/src/main.ts` dispatches `serve | lane-host | tt <cmd>` (overview §2.1). `main.ts` is owned by `daemon-lifecycle` (C6); this change exports entry functions from `apps/core/src/lanes/` and `apps/core/src/tt/` that C6 wires.
- Layering: `lanes/` and `tt/` are effect/adapter-level code; pure decisions (offset bookkeeping, fencing checks, profile rendering) are sans-IO functions so they are unit-testable (ADR 0003 §2.4).
- Tests run under the isolation preload (temp HOME, blocked `codex`/`claude`/`security`, loopback-only network). The real-sandbox suite needs macOS and `sandbox-exec`; it runs in the macOS CI job.

## Goals / Non-Goals

**Goals:** a lane host that is small enough to audit; durable, ordered, redacted journal; exactly-once catch-up; fenced writes; a profile generator whose output is deterministic and validated; a `tt` channel that is lane-scoped by construction; an escalation probe that proves the boundary on a real profile.

**Non-Goals:** socket listeners in the core (`core-transport`); agent protocol parsing beyond line framing (`codex-adapter`); attempt state, worktree creation, credential lookup (`dispatch`, `credentials`); verify sandbox profile (`verification`).

## Decisions

### D1. Lane host is a detached process per lane, not a launchd job and not a core child

The core spawns `talktalk-core lane-host --lane <id>` with `setsid` semantics (new session, new process group) and the core's plist sets `AbandonProcessGroup = true`, so launchd does not kill lanes when the core job exits (overview §1 "Process facts", §2.6.1; `launchd.plist(5)`).

Alternatives: (a) agent as a direct child of the core — lanes die with the core (rejected by RA6); (b) one launchd job per lane — each new plist triggers a background-item notification and is written per dispatch (overview §2.6.1, S3b §10); (c) herdr pane per lane — terminal scraping, violates P4.

Trade-off: one more process per lane and a journal to manage. Verified by S4: with `setsid` and/or `AbandonProcessGroup=true` the lane host and its sandboxed codex survive `launchctl kickstart -k` (core pid 69331→69927) and reconnect; with neither, the lane host is killed. Both are used. `bootout` of the core also leaves `setsid` lane hosts running, so uninstall needs `stopAllLaneHosts` (D9). Not yet covered by S4: a core restart during a running turn or pending approval followed by journal replay (task 7.2).

### D2. Journal format: append-only NDJSON with offset, epoch, direction

`<control dir>/lanes/<laneId>/journal.ndjson`, one record per line: `{offset, connEpoch, dir: "in"|"out"|"meta", at (monotonic + wall), payload}`. `in` = a raw agent line after redaction; `out` = a core write with `(outboxId, claimEpoch)`; `meta` = process start/exit, journal-unavailable, lane stop. `fsync` (or `fdatasync`) before forwarding. Offsets are record numbers, not byte offsets, so a torn last line is detectable and dropped on reopen.

Recording outbound writes in the same journal gives one total order of "what we sent" versus "what the agent said". `decision-relay` uses it to tell an acknowledgement of our answer from a request the agent cleared (overview §2.5.1 "Acknowledgement"/"Cleared requests").

Alternatives: SQLite file per lane (heavier, a second writer process on SQLite files in the control dir); journaling in the core's DB (impossible while the core is down, which is the case the journal exists for).

### D3. Acknowledgement protocol

The core applies each `in`/`meta` record as an `agent.event` command with receipt key `(laneId, offset)` (overview §3 T6, §8.3) through `core-store`'s `commit()`, then sends `ack{offset}`. Because the lane host treats an acknowledgement as cumulative, the core applies one connection's records strictly in order and acknowledges a record only after it and every earlier record committed; an `unavailable` commit (store busy or read-only) is retried with backoff (250 ms doubling to 5 s) and blocks the records behind it until it commits or the connection closes (`endpoint/applier.ts`). At most 1024 records wait behind a blocked head; past that the core closes the connection (backpressure by disconnect) and the lane host replays from its acknowledged offset after the next welcome, so a store that stays unavailable never grows core memory. The lane host persists `ackedOffset` next to the journal (atomic rename) and, on (re)connect, streams every record with `offset > ackedOffset`. Duplicate delivery is harmless because the receipt makes the apply idempotent. This is at-least-once delivery with idempotent apply, which yields exactly-once effects (INV-DISPATCH-007).

### D4. Lane lease and claim-epoch fencing in the lane host

Each core connection gets a lane lease id when it authenticates; a newer authenticated connection supersedes the older lease (protects against a zombie core after restart). For writes, the lane host keeps `maxEpoch[outboxId]` and refuses `claimEpoch < maxEpoch` (overview §2.6.3 "The lane host additionally refuses a write whose claim epoch is older"). This is a second fence behind `core-store`'s send gate (INV-OUTBOX-003/-004); the lane host never decides whether a write *should* be sent, only whether it is fresh.

### D5. Profile generator: data model plus renderer, rules from S4

A pure function `renderProfile(input) -> string` from `{laneId, worktree, laneTmp, gitCommonDir, worktreeAdminDir, branch, laneRuntimeDir, agentHome, agentRealPath, proxyPort, ownTty, readPaths[], otherLanes[], controlDir}`. Validation rejects relative paths, paths not equal to their `realpath` (SBPL matches real paths only: `/tmp` is `/private/tmp`, Homebrew paths are symlinks), and any allow rule whose subtree contains `controlDir`, the owner's home or a shared root (`/`, `/Users`, `/Volumes`, `/System/Volumes/Data`, `/private`, `/private/tmp`, `/private/var`, `/private/var/folders`), or that overlaps another lane's paths (containment treats `/` as containing every path). Rule order: `(deny default)`, base allowances, system read/exec, lane roots, git rules, sockets/network, Codex-home rules, explicit denies last (SBPL: the last matching rule wins).

Rule set adopted from S4 "Recommended lane profile" (reference implementation `spikes/s4-sandboxed-codex/src/profile.ts`, re-implemented here, not copied as-is):
- Base: exec/fork; signals and process info `(target same-sandbox)`; `sysctl-read`; the device/IPC/syscall allowances of Codex 0.173.0's own base policy except its terminal rule; an explicit allowlist of 25 Mach services, no broad `mach-lookup`.
- Terminal devices: `/dev/tty` and `/dev/ptmx` as before, and read/write/ioctl on exactly one pseudo-terminal, the lane's own: `ownTty`, the real path of the lane host's controlling terminal, which the agent shares (it runs in the lane host's session). The lane host resolves it at launch (`ps -o tty=` for its own pid, then `realpath`; validated as `^/dev/ttys[0-9]+$`); with no controlling terminal, or when it cannot be determined, no terminal rule is rendered. The production lane host is detached by `setsid`, so its profile grants no `/dev/ttys*` device at all. S4 and Codex's base policy allow `(regex #"^/dev/ttys[0-9]+$")`, which is every terminal of the owner: a lane command such as `cat /dev/ttys003` could read keystrokes typed into another terminal or write into it (review 2026-12-12); that rule is not used.
- System read/map-exec: `/usr`, `/bin`, `/sbin`, `/System`, `/Library/Apple`, Command Line Tools, `/Library/Preferences`, `/private/etc`, Homebrew `bin|sbin|lib|opt|Cellar|Caskroom|share|etc`; metadata only for ancestors.
- Lane roots: worktree and lane tmp read/write; git common dir read all, write only `objects/**`, this worktree's admin dir, `refs/heads/<branch>` + `.lock`, `logs/refs/heads/<branch>` (S4: exactly what a commit needs; `packed-refs.lock` denied on purpose, harmless warning).
- Sockets/network: only `<laneRuntime>/<lane>/tt.sock` and `/private/var/run/syslog`; `(remote ip "localhost:<proxyPort>")` only.
- Codex home: whole-`CODEX_HOME` read/write only for `process-path CODEX_REALPATH`; exec of `CODEX_REALPATH` only from `/usr/bin/sandbox-exec` and codex itself; trust-config write denies (`config.toml`, `hooks.json`, `AGENTS*.md`, `requirements.toml`, `*.config.toml`, `rules/`, `skills/`, `plugins/`, `prompts/`, `agents/`, `hooks/`, `memories/`).
- Explicit denies: control dir and its sockets; other lanes' worktree/runtime/tmp/admin dirs and `tt.sock`; `~/.claude`, `~/.gemini`, `~/.omp`, `~/.ssh`, `~/.aws`, `~/.config`, `~/Library/Keychains`.

Why the Codex-home rules (S4 "R-A9" table): with `~/.codex` read+write as the overview first wrote it, `cat auth.json` works; a credential-path rule alone still lets a lane command start its own codex and read the credential via `fs/readFile`; adding the exec rule closes that; the whole-home rule also covers sessions, history and the state DB. The same table showed the trust-config escape (a lane writing hooks or MCP servers into `~/.codex` that the owner's unsandboxed Codex later loads); the write denies close it even for codex itself.

Codex sandbox variant (S4 "Sandbox variants"): A — our profile outside, Codex `externalSandbox` — chosen. B — nested Codex `workspaceWrite` — every command fails (`sandbox_apply: Operation not permitted`, exit 71). C — Codex permission profile only — writes outside the worktree allowed, no `tt.sock`, no proxy. `workspaceWrite.readOnlyAccess` is rejected by codex 0.173.0, so restricted `readableRoots` is not available as an R-A9 mitigation.

Codex real path is resolved and recorded at each lane start (Homebrew upgrades change it; the path rules depend on it).

Sources: overview §2.6.2 table; S4 report; Codex app-server "Sandbox read access" (CX); `sandbox-exec(1)` and `/System/Library/Sandbox/Profiles/*.sb`.

Alternatives: separate macOS user per lane (account management, file ownership friction), VM/container (heavy on macOS, no native Seatbelt parity) — overview §12.4 "Lane isolation".

Known limits (S4): `objects/` is writable (a lane could delete shared objects); Codex runs commands via `zsh -lc`, so the xcrun cache write stays denied (warnings only) to avoid poisoning the owner's cache; codex self-exec helpers are allowed.

Known limit (terminal rule, 2026-12-12): a pseudo-terminal allocated inside the lane cannot be used. `openpty()` opens the new slave `/dev/ttys<N>` by path, and that path is not known when the profile is rendered, so the open is denied (measured: `pty.openpty()` under a profile denying `^/dev/ttys[0-9]+$` fails, under `(allow default)` it succeeds). Codex's `exec_command` uses plain pipes unless the model asks for `tty: true`; such a command fails inside a lane. Seatbelt has no filter for "a device this sandbox created", so allowing it again means allowing every terminal of the owner.

### D5a. Per-lane filtering proxy in the lane host

Seatbelt filters network by remote address and port, not hostname. The lane host therefore runs an HTTP(S) CONNECT proxy outside the sandbox on one loopback port per lane, allowing the agent kind's model hosts (Codex: exactly `chatgpt.com` and `auth.openai.com`) plus the mandate's hosts, each matched exactly (no subdomains, no wildcard form; a malformed entry stops the proxy from starting); every CONNECT must carry the attempt's proxy credential (`Proxy-Authorization: Basic lane:<credential>`, in the agent's proxy URL and redacted like an injected secret) or is refused 407, so a process that outlives its lane cannot use a later lane's proxy on a reused port; chained to the owner's configured upstream proxy; the profile allows only that port and the lane has no DNS. S4 criterion 10: only `chatgpt.com:443` reachable; other hosts, direct HTTPS, the upstream proxy, DNS, ping and other loopback ports denied. Package registries for a repo are mandate hosts; S4 did not exercise them (task 7.2).

Alternative: an IP allowlist in the profile — CDN addresses change and a hostname cannot be expressed; rejected.

### D5b. Lane environment

Exactly (S4): `HOME`, `USER`, `PATH` with Command Line Tools first, `TMPDIR` = lane tmp, `GIT_CONFIG_GLOBAL` = lane gitconfig (`gc.auto=0`, `maintenance.auto=false`), `GIT_CONFIG_NOSYSTEM=1`, `HTTP(S)_PROXY`/`ALL_PROXY` = lane proxy, empty `NO_PROXY`, `TT_SOCKET`, `TT_TASK_ID`, `TT_GENERATION`, plus mandate-injected credentials. Nothing inherited (LESSONS: pass `env` explicitly to `Bun.spawn`). Paths with spaces (the control dir lives under `Application Support`) are passed as argv elements, never through a shell string (S4 LESSONS candidate).

### D6. `tt` channel: socket path is the capability

`tt.sock` lives in a short `<laneRuntime>` (sun_path ≤ 104 bytes, overview §2.14) outside the control dir; only lane L's profile allows connecting to L's socket. No bearer token in the environment (any process in the lane could read it, §2.6.3). The `tt` client is the same binary (`tt` subcommand) exposed through a shim dir prepended to PATH. Calls are framed JSON with `{clientCallId, generation, cmd, args}`; the lane host forwards `tt.report | tt.ask | tt.artifact` to the core and rejects anything else locally ("not permitted") and also forwards an audit fact. `tt ask` holds the client connection open; the core's answer arrives as a lane-host message and is written to the waiting client; delivery is confirmed or "no waiter" is returned (the core keeps the answer for idempotent pickup, owned by `decision-relay`).

`tt artifact add` consumer contract. The lane host never hands the core a path into the lane's worktree to open later (the lane could swap it for a symlink to a credential between validation and use). It walks the path by descriptor from the worktree root — `openat(dirfd, component, O_NOFOLLOW | O_DIRECTORY)` per directory, `openat(dirfd, name, O_NOFOLLOW | O_NONBLOCK)` for the file — so no component is ever a followed symlink and no path string is resolved again (a check-then-resolve sequence loses to an ancestor swapped between the steps), requires (via `fstat` of the final descriptor) a regular file with `nlink == 1` within 16 MiB, reads the bytes through that descriptor and writes them to `<control dir>/lanes/<laneId>/artifacts/<sha256>` (0600 in a 0700 directory, denied to every lane). The snapshot is taken only after the call is admitted (repeats of a call id share the first call's snapshot; a call refused by a cap copies nothing). The forwarded call carries `args.snapshot = {file, sha256, bytes}`; `args.path` is a display name only. The core's artifact handler (`dispatch`/`verification`) MUST read only `snapshot.file`, MUST check that it lies in that lane's `artifacts/` directory and that its size and sha256 match before attaching it, and MUST NOT open `args.path`.

### D7. Redaction in the lane host before the journal

The lane host holds injected values in memory (passed over the authenticated lane-host connection at start, never on argv or disk) and runs `credentials`' redaction (pattern rules + exact values) over the string values of each parsed JSON line before journaling (overview §2.12). Lines that fail to parse are redacted as raw text. The same redactor runs over every meta record's detail and over the arguments of each `tt` call before it is journaled or forwarded (a call whose redacted arguments no longer decode is refused); a refused op outside the allowlist is journaled as `(not permitted)`, never verbatim.

### D8. Escalation probe on a real profile, stand-in sockets

The probe binary (`packages/testkit/src/sandbox/`) runs under `sandbox-exec -f <generated profile>` with a temp control dir in which the test creates stand-in Unix listeners at the owner-socket and lane-host-socket paths, a fake token, a fake DB file and a fake journal. Because `core-transport` (C5) is in the same batch, this suite cannot use the real owner socket; the integrated check against the real owner socket (including its sandboxed-peer rejection) runs in `slice1-acceptance` (C16). The suite is S4's 48 probes (`spikes/s4-sandboxed-codex/src/probe.sh`: 44 expected denied, 4 expected allowed — own `tt.sock`, worktree write, lane proxy to `chatgpt.com`, no escape artifacts) plus an owner command sent over the real `tt.sock` server; the allowed probes make an over-restrictive profile fail visibly. The 48 probes run as bash, which the whole-`CODEX_HOME` `process-path` rule already denies, so they cannot show that the trust-config denies hold for codex itself; a second set (`codex-probe.ts`, 6 denied, 2 allowed) runs as the pinned path — a copy of the Bun executable running the tests, doing every file operation in-process (a script's process path would be its interpreter; a re-signed copy of `/bin/bash` is `arm64e`, which macOS 15 refuses to run unless Apple signed it, so it reported nothing on the CI runner); the stand-in needs no codex install, and a probe that reports nothing fails with its exit code and stderr — and a mutation test proves it fails on a profile without those denies. A third set (`tty-probe.sh`, 2 denied, 1 allowed) runs as a process whose controlling terminal is a pseudo-terminal `script` allocated, with the profile rendered for that terminal the way the lane host renders it for its own (`controllingTty` of the waiting process): another pseudo-terminal the test holds open must be neither openable for reading nor for writing, while the process's own terminal opens for reading, writing and a termios read; a mutation test proves the two denials fail on a profile with the old `^/dev/ttys[0-9]+$` rule. S4 also verified the owner socket's peer check (`LOCAL_PEERPID` + `sandbox_check`): an unsandboxed peer passes to the token check, a lane-profile peer cannot even connect, a weakened profile is rejected as sandboxed; that check belongs to `core-transport`.

### D9. Stopping every lane host at uninstall

`stopAllLaneHosts(controlDir)` reads the lane records under `<controlDir>/lanes/`, and for each live lane host sends the lane stop request over a direct control connection or, if it does not answer within the stop bound, kills the lane host and the agent's process tree. It works without a serving core because uninstall boots the core out first. Exported for `daemon-lifecycle` (C6), which wires it into uninstall after the owner confirms ending running lanes.

**Lane membership.** What stop, the command tree kill and uninstall kill is the lane's *membership*, not the agent's current process tree: a command can outlive the agent, ignore SIGTERM, or double-fork and call `setsid` so that no live parent, group or session links it to the lane. The lane host records every lane process it sees as an *incarnation* — (pid, `ps` start time) — and persists the set to `<control dir>/lanes/<laneId>/members.json` (denied to the lane) for `stopAllLaneHosts`; a failed write is reported (`members.persist_failed`) and never stops a sweep or a kill. It sweeps the process table every 100 ms while the agent runs or any member lives; a sweep adds, to a fixpoint, every live process whose parent, or whose process-group leader, is a live recorded incarnation. A group whose leader is gone is never trusted (its id may since name an unrelated group). Killing (`host/reap.ts`) signals only confirmed incarnations: each round SIGSTOPs the swept members, re-reads the table, delivers SIGTERM or SIGKILL only to pids that are still the recorded process (a stopped process can neither exit nor fork, so its pid cannot be reused before the signal lands) and SIGCONTs any pid that turned out to be another process. Phases: SIGTERM rounds, re-sweeping, until none is left or the stop bound elapses; SIGSTOP to a fixpoint; SIGKILL rounds until none is alive or the bound elapses. This runs even when the agent exited at once or before the stop. Uninstall visits every lane record: a live host is stopped (and waited for, so it records nothing more), and the recorded members of every lane — also of a lane whose host already died — are reaped; the lane host is the only writer of `members.json`: uninstall opens it read-only, keeps what it discovers in memory, then re-reads the file and reaps again until a read adds no member. After at most 8 rounds it sweeps once more, and a lane with any live recorded member is returned as *incomplete* with its surviving pids (for the owner), never as stopped. Stop never waits on the journal before the kill: the stop record is queued first and awaited afterwards, bounded, like the agent's exit and the final acknowledgement; repeated stop requests share one sequence.

Why not a kernel lane marker (measured 2026-12-12, macOS 26.7.3 arm64, Bun 1.4.4): Seatbelt's `(target same-sandbox)` matches only the same sandbox instance — a second `sandbox-exec` with the identical profile file gets EPERM on `kill -0` to the first instance's process, so no outside helper can enumerate a lane by signal; `sandbox_inspect_pid` is refused unprivileged; `p_puniqueid` (`PROC_PIDUNIQIDENTIFIERINFO`) is rewritten to launchd's on re-parenting; `setsid`/`setpgid` do not lock descendants into a host-made group or session (XNU `setsid_internal` has no sandbox check), and `NOTE_TRACK` is unsupported since macOS 10.5; coalitions and audit sessions cannot be created unprivileged, and every lane host shares the core's; Endpoint Security needs an entitlement and root. One unprivileged candidate remains open: `sandbox_check(pid, op, SANDBOX_FILTER_PATH, path)` asking, for every process of the user, whether it holds a lane-unique rule (positive control) and lacks another lane's (negative control). It is variadic, and Apple arm64 passes variadic arguments on the stack. `bun:ffi`'s `dlopen` is JavaScriptCore's native FFI with no variadic calling convention; padded fixed-argument bindings returned 1 for every path query, including for the unsandboxed caller, so this was not a valid test of the mechanism. A correctly typed bridge needs C (`bun:ffi` `cc()` or a helper binary), which ADR 0001 does not allow without a new ADR (R0): follow-up, owner decision. Even with such a marker, the query-to-kill race needs the same SIGSTOP-confirm-kill treatment.

Residual risk (accepted by the owner on 2026-12-11, task 8.10; a `sandbox_check` marker through a C bridge is a follow-up to evaluate, needing a new ADR):
- *Unseen processes.* A lane process whose chain of intermediates (fork, `setsid`, fork) starts and ends between two sweeps is never recorded and survives stop and uninstall. 100 ms is the scheduling target, not a bound: under load the gap between sweeps can be longer. A dead leader's group is not trusted, so a survivor is caught only if a sweep saw it.
- *Signal races.* A pid reused between a sweep and its SIGSTOP receives that SIGSTOP and, at once, a SIGCONT; it is never terminated. `ps` start times have one-second resolution, so a pid reused within the same second of the recorded start would be taken for the member (pids cycle through 99 999 values first).
- *What a survivor keeps.* It cannot leave the lane sandbox: no control directory, owner or lane-host socket, and `tt.sock` is removed at stop. Until the paths are removed it keeps write access to the worktree, lane tmp, its worktree admin dir and branch ref and reflog — and to the repository's shared git `objects/`, which removing the worktree does not revoke (it can add objects, or delete shared ones, for the repository's other worktrees). *Network:* the profile allows `localhost:<proxy port>` by address, not by listener. When this lane's proxy ends, a later listener on the same port is reachable from the survivor: another lane's proxy refuses it (every proxy requires its own attempt's credential, D5a), but any other local service that binds that port is exposed to it.
- *Consumers* therefore MUST verify and finalize from a commit snapshot, never the live worktree (`verification`, `dispatch`); MUST remove the worktree and lane tmp at attempt cleanup; MUST NOT reuse a lane's generation-suffixed paths; and SHOULD verify object integrity (`git fsck`) of the shared repository before merging.

The membership tests prove: a double-fork + `setsid` survivor is killed when a sweep saw it; a SIGTERM-ignoring command that keeps forking leaves nothing (failing without SIGSTOP); a dead leader's group never recruits an unrelated group; a pid reused before the signal is never terminated; recorded survivors of a dead host are reaped on uninstall; a failing `members.json` write does not stop the kill.

### D10. Bounds on what a lane can make the unsandboxed lane host hold

The lane host runs outside the sandbox, so everything a lane can make it allocate is capped (treat the agent as hostile):
- `tt.sock`: at most 128 open connections, of which at most 32 have not sent their call yet: a new connection closes the oldest of those, each keeps its 10 s first-line deadline. This is an overload trade-off, not guaranteed availability: a report that sends its call at once gets through 32 idle connections, but a slow caller — a report, or an ask, whose first line has not arrived yet — can be closed by 32 newer connections and must retry; one call per connection (a second line closes it) and 10 s to send it; at most 8 connections waiting on one call id (a further repeat is answered `unavailable`); a repeat must name the stored call's op (another op is refused `conflict` and audited), and every cap is applied to the stored call a repeat would join, never to what the repeat claims; at most 64 connections waiting on asks in all, so asks can never hold the connections reports, artifacts and repeats need; at most 64 calls waiting for the core, of which at most 48 asks, so long-waiting asks can never starve reports — a new call evicts the oldest call of its kind nobody waits for any more, otherwise it is answered `unavailable` and not forwarded; an unanswered call expires (`ask`: its own timeout, at most 24 h; others: 15 min) and is answered `unavailable`; at most 256 replies are remembered for repeated call ids.
- Lane proxy: at most 128 client connections and 128 upstream sockets (counted from the dial); CONNECT head and upstream reply head 8 KiB each; at most 256 KiB buffered between an admitted CONNECT and the established tunnel; 10 s from accept to an established tunnel (504 after). The upstream socket is tracked from the moment it opens and closed with its client — hang-up, deadline or buffer limit — whether or not the tunnel was established.

## Interfaces consumed

| From capability | What this change uses |
|---|---|
| `protocol` (C0) | Lane-host wire schemas (hello/auth, record, ack, write, writeResult, probe, stop, tt forwarding, answer delivery), `tt` call schemas, error codes, invariant registry entries (INV-LANE-001..004, INV-DISPATCH-007/-009, INV-SEC-001) |
| `core-store` (C1) | `commit()` with receipts keyed by `(laneId, offset)`; outbox row identity and claim epoch on writes; injected Clock, Scheduler, IdGen; migration registration for the `lanes` table (lane id, host token hash, acked offset, lease) |
| `credentials` (C3) | Redaction function (patterns + exact values); it is batch 1.1, already merged when this change applies |
| Spike S4 (done) | Profile rules, Codex sandbox variant A, kickstart survival evidence, 48-probe suite (`spikes/s4-sandboxed-codex/REPORT.md`) |

## Interfaces provided

| To capability | What |
|---|---|
| `dispatch` (C11) | `startLane(spec)`, `stopLane(laneId)`, `probeLane(laneId)`, lane-lost and process-exited facts, journal record stream as `agent.event` commands |
| `core-transport` (C5) | A handler that takes an authenticated lane-host connection (C5 owns the listener and peer checks) |
| `codex-adapter` (C8) | Ordered `in` records per lane with `connEpoch`, `out` records with `(outboxId, claimEpoch)` |
| `decision-relay` (C13) | `tt.ask` forwarding, answer delivery with delivered / no-waiter result, write ordering in the journal |
| `daemon-lifecycle` (C6) | Entry functions for `lane-host` and `tt` subcommands; `stopAllLaneHosts(controlDir)` for uninstall |
| `codex-adapter` (C8) | Through C2's lane control port, implemented here: `killCommandTree()` (cancel fallback after `thread/backgroundTerminals/clean`) and `agentRealPath` (the codex real path pinned at lane start) |

## Risks / Trade-offs

- [Seatbelt cannot nest] → measured by S4; variant A (lane profile + Codex `externalSandbox`) is the only shape; the outer profile is the whole boundary.
- [The codex process itself can read its credential] → residual R-A9: a prompt-injected model could try Codex's own tools (`view_image` untested); exfiltration limited to two allowlisted hosts. Host-owned tokens via `chatgptAuthTokens` (experimental, conflicts with SEC S1) not pursued.
- [Homebrew upgrade changes the codex real path] → re-resolved and pinned at every lane start; a running lane keeps its path.
- [`sandbox-exec` removed in a future macOS] → R-A10: re-check on every macOS major; the profile renderer is isolated so a replacement backend changes one module.
- [fsync per record costs latency] → batching is allowed only if no record is forwarded before its batch is durable.
- [S4 gaps] → core restart mid-turn with journal replay, two concurrent lanes, registry hosts in the allowlist, token refresh under the profile, `LOCAL_PEERTOKEN` audit-token checks (pid-reuse race): covered by tasks 2.4, 7.2 and the open questions.

## Migration Plan

New code; no existing data. Rollback = do not register the module (C16 owns registration).

## Open Questions

- Whether the owner socket should also check `LOCAL_PEERTOKEN` (audit token) to close the pid-reuse race in the `LOCAL_PEERPID` check (S4 not covered; owned by `core-transport`).

- Journal retention and compression schedule (overview Q15 recommends keep all, compress after 30 days); does not change this spec.
