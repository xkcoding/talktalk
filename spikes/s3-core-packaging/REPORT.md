# Spike S3 report: core packaging (Tauri bundle, SMAppService LaunchAgent, signing)

- **ADR:** 0001 §4 (core as a LaunchAgent via SMAppService, hardened runtime + JIT), 0003 §2.8 and §2.10
- **Date:** 2026-12-09
- **Verdict:** **PARTIAL.** The bundle layout, the per-binary signing and the verifier work, and the agent
  registers and runs. But without a Team ID, an SMAppService agent **stops launching after every rebuild**,
  whether signed ad hoc or with a self-signed certificate, and re-registering does not fix it. A stable
  self-signed identity does keep Keychain item access across rebuilds.

| # | Question | Verdict | Evidence |
|---|---|---|---|
| a | Core keeps its own JIT entitlement and hardened runtime; shell gets no JIT | **PASS** | core `flags=runtime`, entitlements `{allow-jit}`; shell exe and app `flags=runtime`, entitlements `{}`; `tauri build` copies `bundle.macOS.files` without re-signing them (bundler source and build log agree) |
| b | Registered and launched as a per-user LaunchAgent via `SMAppService.agent(plistName:)` | **PASS** (first install) | `register` → `enabled`; `launchctl print` → `state = running`; core answered on its 0600 socket; `unregister` → `notRegistered`; no approval dialog, only an advisory "can run in the background" notification |
| c | Verifier proves the bundle is correct | **PASS** | `verify-bundle.ts`: 18 checks, exit 0 on good bundles; 4 tampered bundles fail on the right checks |
| d | Keychain and Login Items survive rebuilds (self-signed vs ad hoc) | **PARTIAL** | Keychain: self-signed PASS (rebuilt core reads the item), ad hoc FAIL (-25293). LaunchAgent: FAIL for both — `Launch Constraint Violation` after the rebuild |

## 1. Environment

| Item | Version |
|---|---|
| macOS | 26.7.3 (25G342), arm64; Command Line Tools only (no Xcode) |
| Bun | 1.4.4, `bun build --compile --target=bun-darwin-arm64` |
| TypeScript | 7.0.2 |
| Rust | 1.91.1 (Homebrew on this machine; ADR 0003 pins 1.100.1), edition 2024, clippy `-D warnings` clean |
| Tauri | tauri-cli 2.10.1 (bundler 2.8.1); tauri 2.12.7, tauri-build 2.7.6, wry 0.57.4 |
| SMAppService | `objc2-service-management` 0.3.2 (~40 lines of Rust in the shell, no Swift helper) |
| Sizes | core 88.7 MB; shell 8.6 MB; `.app` 93 MB |

Sources: objc2-service-management docs (Apple `SMAppService.h` comments); tauri-bundler source at
`tauri-cli-v2.10.1` (`bundle/macos/{app,sign}.rs`, `tauri-macos-sign/src/keychain{,/identity}.rs`, read from
a deleted temp clone); Tauri config reference. No other app's or agent's data was read; the login keychain
was not written.

## 2. What was built

```
TalkTalkS3.app/Contents/
  Info.plist                              CFBundleIdentifier=<id>, LSMinimumSystemVersion=13.0
  MacOS/talktalk-s3-shell                 Tauri shell: hardened runtime, no entitlements
  MacOS/talktalk-core                     Bun core: identifier <id>.core, hardened runtime, allow-jit
  Library/LaunchAgents/<id>.core.plist    Label, BundleProgram, ProgramArguments, AssociatedBundleIdentifiers
```

- `core/main.ts`: `--version`; `jit` (hot loop tiered to DFG, measured with `bun:jsc`; Wasm;
  SharedArrayBuffer); `serve` (Unix socket in a 0700 dir, socket 0600); `kc-write`/`kc-read` via
  `core/keychain.ts` (FFI to the file-based Keychain API on a temporary keychain, interaction disabled).
- `shell/`: hand-written Tauri 2 crate; `agent register|unregister|status|settings` calls SMAppService.
- `scripts/build.sh adhoc|selfsigned [build-id]`: compile → sign core → render plist → `cargo tauri build`
  with an overlay adding `bundle.macOS.files` → for self-signed, `--no-sign` + own outer `codesign`.
  `S3_BUNDLE_ID` gives a fresh id per experiment.
- `scripts/signing-identity.sh create|unlock|delete`: throwaway keychains + self-signed codeSigning
  certificate; private key files deleted after import; random password never printed; search list restored.
- `verify-bundle.ts`: §3.3.

## 3. Results

### 3.1 (a) Per-binary signing — PASS

```
MacOS/talktalk-core     Identifier=dev.talktalk.spike.s3.core  flags=0x10002(adhoc,runtime)  {allow-jit}
MacOS/talktalk-s3-shell Identifier=dev.talktalk.spike.s3       flags=0x10002(adhoc,runtime)  {}
TalkTalkS3.app          Identifier=dev.talktalk.spike.s3       flags=0x10002(adhoc,runtime)  {}
codesign --verify --strict --deep: valid on disk / satisfies its Designated Requirement
```

- `tauri build` does not re-sign `bundle.macOS.files`: `externalBin`, frameworks and the main binary go into
  `sign_paths`; custom files are only copied; the app is signed last without `--deep`. `externalBin` would be
  signed with the app's single entitlements file, so it **must not** be used for the core.
- The shell runs without JIT (WKWebView JIT lives in Apple's WebContent XPC service).
- Minimal core entitlements: none → `TypeError: bun:ffi requires the JIT`; **`allow-jit` only → pass**
  (DFG, Wasm, SharedArrayBuffer, FFI). `allow-unsigned-executable-memory` not needed.

### 3.2 (b) SMAppService LaunchAgent — PASS on first install

```
agent status    → {"status":"notFound"}
agent register  → {"ok":true,"status":"enabled"}
launchctl print gui/501/dev.talktalk.spike.s3.core → state = running; parent bundle identifier = dev.talktalk.spike.s3
socket ping     → {"ok":true,"name":"talktalk-core","bun":"1.4.4","ppid":1,...}
agent unregister → {"ok":true,"status":"notRegistered"}
```

- No approval for an agent: BTM creates the item `[enabled, allowed, not notified]` and posts an advisory
  notification only.
- `backgroundtaskmanagementd`: "Bundle identifiers from launchd plist ignored because the executable doesn't
  have a Team ID" — `AssociatedBundleIdentifiers` has no effect for ad hoc / self-signed builds.

### 3.3 (c) Verifier — PASS

`bun verify-bundle.ts <app> [--bundle-id id] [--signature adhoc|certificate] [--json]` checks strict deep
signature; Mach-O inventory; core identifier, hardened runtime, entitlements exactly `{allow-jit}`; shell and
app identifiers, hardened runtime, no `com.apple.security.cs.*`; same signer for core and app; agent plist
location, `Label`, `BundleProgram` → existing executable, no absolute `Program`,
`AssociatedBundleIdentifiers`; `LSMinimumSystemVersion >= 13`. Both final builds `OK: 18/18`.

| Tamper | Failing checks |
|---|---|
| `codesign --force --deep` over the app | core identifier and entitlements (core then fails: bun:ffi requires the JIT) |
| shell signed with `allow-jit` | `shell.noCodeSigningExceptions` |
| plist edited after signing | strict deep verify, `agent.bundleProgram` |
| core without `--options runtime` | `core.hardenedRuntime` |

### 3.4 (d) Persistence across rebuilds

Keychain item ACL (temporary keychain):

| Signature | ACL requirement | Read from rebuilt core |
|---|---|---|
| ad hoc | `cdhash H"…"` | **-25293** (errSecAuthFailed) |
| self-signed | `identifier "<id>.core" and certificate leaf = H"…"` | **0** (same secret) — only while the same certificate is used |

LaunchAgent after a rebuild — **FAIL for both**:

```
launchd: xpcproxy exited due to OS_REASON_CODESIGNING | Launch Constraint Violation (Constraint not matched)
launchctl print: job state = spawn failed; properties = … | needs LWCR update | has LWCR
```

Registration stores a lightweight code requirement (LWCR) for `BundleProgram`; a rebuilt core no longer
matches. Re-register, launchd self-repair (`Unable to get updated LWCR for (<uuid>, (null), 501), error
0x16`), unregister + register, and a clean register-b1 → rebuild-b2 → unregister → register-b2 flow all
still fail: BTM keeps the record and its LWCR across unregister. The `(null)` sits where a Team ID would be.
**Inference, not verified:** with a Team ID (Apple Development or Developer ID), LWCR repair after an update
should work — this is the normal update path for distributed apps.

**Dev loop that works:** `launchctl bootstrap gui/$UID <plist with absolute Program>` from the build folder,
rebuild, `launchctl kickstart -k` → new build serves; no LWCR, no BTM record; session-only.

### 3.5 ProcessType

| ProcessType | jit hot loop ms (3 runs) |
|---|---|
| Background | 211, 245, 345 |
| Adaptive | 178, 176, 289 |
| Standard | 109, 88, 85 |
| Interactive | 107, 87, 85 |

`Background` throttles the core 2–4×; use **`Standard`**.

## 4. Gotchas

1. Without a Team ID, every core rebuild breaks a registered SMAppService agent; BTM records survive
   `unregister`. Never register dev builds under the release bundle id.
2. BTM records cannot be deleted one at a time (`sfltool resetbtm` resets every app — not used).
3. `AssociatedBundleIdentifiers` is ignored without a Team ID.
4. codesign finds a self-signed identity in a separate keychain only while that keychain is on the user
   search list (`build.sh` adds and restores it). Gatekeeper rejects it, as expected for local builds.
5. Tauri's `APPLE_CERTIFICATE` path only accepts Apple certificate prefixes; self-signed builds need
   `tauri build --no-sign` + own `codesign` (`--force --options runtime --entitlements …`, no `--deep`).
6. Shadowed system tools on this machine (pip `xattr`, `log` shell function): call `/usr/bin/...`.
7. Root `.gitignore` ignores `dist/`; the static page lives in `shell/web/`.
8. LaunchAgent PATH/proxy (ADR 0001 R3) not tested.

## 5. Recommended packaging recipe

**Release (needs a Team ID):**

1. `bun build --compile --target=bun-darwin-arm64` → `talktalk-core`.
2. Sign the core first: `codesign --force --sign "<Developer ID Application: …>" --identifier
   <bundle-id>.core --options runtime --entitlements core.entitlements.plist --timestamp talktalk-core`, with
   exactly `com.apple.security.cs.allow-jit`.
3. Tauri: place core and plist via `bundle.macOS.files` (`MacOS/talktalk-core`,
   `Library/LaunchAgents/<bundle-id>.core.plist`), **not** `externalBin`; `hardenedRuntime: true`; no JIT
   entitlements for the shell; `minimumSystemVersion: "13.0"`; Tauri signs the outer app without `--deep`.
4. Plist: `Label` = `<bundle-id>.core`, `BundleProgram` = `Contents/MacOS/talktalk-core`, `ProgramArguments`,
   `AssociatedBundleIdentifiers`, `RunAtLoad`, **`ProcessType` = `Standard`**, `KeepAlive` per product
   decision; no absolute `Program`.
5. Shell registers via `SMAppService.agentServiceWithPlistName`, shows status, links to
   `openSystemSettingsLoginItems()`.
6. CI: `verify-bundle.ts --signature certificate`; **test an update** (register v1, install v2, ping).

**Development (no Team ID):** separate dev bundle id (`<bundle-id>.dev`); never call `SMAppService.register`
for dev builds; run the core via `launchctl bootstrap` + `kickstart -k` (verified) or directly. Keychain:
one persistent self-signed identity in a dedicated keychain file, or a file credential store in debug builds
(GitButler pattern).

## 6. Not covered / open risks

- R-S3-1: SMAppService across updates with a Team ID — untested (no Apple identity, no Xcode).
- R-S3-2: login-keychain behaviour via `SecItemAdd` for self-signed creators — untested (needs owner consent).
- Full agent SDK suite under `allow-jit` only — JIT, Wasm, SAB, FFI pass; SDKs not rerun.
- Notarization, KeepAlive/crash relaunch, login-time bootstrap, app relocation — untested.

## 7. Proposed edits (owner decides)

- ADR 0001 §4: entitlements → "hardened runtime + `com.apple.security.cs.allow-jit` only (S3)"; consequence:
  without a Team ID, dev builds must not register SMAppService.
- ADR 0003 §2.8: non-Apple identities sign with `tauri build --no-sign` + explicit `codesign`, throwaway
  keychain on the search list for the signing step only; verifier = `verify-bundle.ts` or successor.
- LESSONS candidates: never register an SMAppService agent from a dev build under a reusable bundle id;
  call macOS tools by absolute path in scripts.

## 8. Cleanup state

All spike agents unregistered; temp keychains deleted, search list restored; build outputs removed. Left
behind: 8 disabled BTM records for the deleted test bundles (`dev.talktalk.spike.s3`, `.adhocb`, `.self`,
`.selfb`) — the product must not reuse these ids.

## 9. Reproduce

```bash
cd spikes/s3-core-packaging && bun install
S3_BUNDLE_ID=dev.talktalk.spike.s3.<fresh> ./scripts/build.sh adhoc b1
bun verify-bundle.ts shell/target/release/bundle/macos/TalkTalkS3.app --bundle-id dev.talktalk.spike.s3.<fresh> --signature adhoc
eval "$(scripts/signing-identity.sh create)"
S3_BUNDLE_ID=… ./scripts/build.sh selfsigned b1
shell/target/release/bundle/macos/TalkTalkS3.app/Contents/MacOS/talktalk-s3-shell agent register|status|unregister
scripts/signing-identity.sh delete "$S3_DIR"
```

## 10. S3b: classic LaunchAgent persistence

- **Date:** 2026-12-09 (23:46–23:55 local), same machine and toolchain as §1
- **Question:** without a Team ID, does a classic per-user LaunchAgent (plist in `~/Library/LaunchAgents`,
  absolute `Program`) keep launching after the core is rebuilt and re-signed at the same path?
- **Verdict:** **PASS** for all four combinations. The agent launched after every rebuild, through
  `kickstart -k`, through `bootout` + `bootstrap`, and after a plist change. No launch constraint, no LWCR,
  no approval prompt. **Side effect:** each rebuilt binary gets a new Background Task Management record, and
  macOS posts one advisory notification for it at the next BTM scan. This happens with ad hoc and with
  self-signed builds.

### 10.1 Verdict table

| Signing × location | Survives rebuild (`kickstart -k` / `bootout`+`bootstrap`) | BTM record | LWCR / launch constraint | Prompts |
|---|---|---|---|---|
| ad hoc × in-app (`TalkTalkS3.app/Contents/MacOS/talktalk-core`) | **yes / yes** (a1→a2→a3) | `legacy agent`, `[enabled, allowed, notified]`, Name `TalkTalkS3`, Parent `Unknown Developer` | **none** (`properties = runatload`; no AMFI or launchd constraint lines) | no approval; advisory notification at first install and again after rebuilds (§10.3) |
| ad hoc × `~/Library/Application Support/talktalk-s3b/bin/` | **yes / yes** (as1→as2→as3) | same, but Name `talktalk-core` | **none** | same |
| self-signed × in-app | **yes / yes** (s1→s2) | same as ad hoc in-app | **none** | same; a stable certificate does **not** stop the re-notification |
| self-signed × Application Support (`…/selfbin/`) | **yes / yes** (sa1→sa2→sa3, plus a plist edit) | same as ad hoc App Support | **none** | same |

`RunAtLoad`: every `launchctl bootstrap` started the core immediately (`Successfully spawned … because
speculative`). Login: **untested** (see §10.5).

### 10.2 What was run

Labels and bundle ids were new: `dev.talktalk.spike.s3b.{adhoc,adhocas,self,selfas}.core` and
`dev.talktalk.spike.s3b.probe`. Helpers:

- `scripts/build.sh` has two opt-ins with unchanged defaults. `S3_CORE_ONLY=1` compiles and signs only
  `build/talktalk-core`. `S3_EMBED_AGENT_PLIST=0` leaves the SMAppService plist out of the app, matching the
  classic design.
- `s3b/s3b.sh`:
  - `install`: writes the plist and bootstraps it. The plist has `Program` = absolute path, `ProgramArguments`
    `[path, serve]`, `RunAtLoad`, `ProcessType = Standard` and stdout/stderr in `/tmp`.
  - `uninstall`, `bounce` (bootout, wait, bootstrap), `kick` (`kickstart -k`).
  - `place`: atomic copy-and-rename into Application Support.
  - `ping`: socket round trip that returns `buildId` and `execPath`.
  - `state`, `logs`.
  - `btm`: `sfltool dumpbtm` filtered to this spike's records only.

Per variant: build b1 → `install` → ping → rebuild b2 at the same path (new cdhash, new inode) →
`kick` → ping → `bounce` → ping → (rebuild b3 → bootstrap) → ping. Self-signed builds used one throwaway
identity from `scripts/signing-identity.sh` for the whole run. Its keychain was on the search list only
during `codesign`, and the list was checked as restored after every build.

```
# ad hoc, in-app: rebuild while running, then kickstart -k
before: {"buildId":"a1","pid":47645,"execPath":".../TalkTalkS3.app/Contents/MacOS/talktalk-core"}
kick:   {"buildId":"a2","pid":51236,...}   launchctl print: state = running, runs = 2, last exit code = 0, properties = runatload
bounce: {"buildId":"a2","pid":51707,...}
a3 (rebuilt while booted out) + bootstrap: {"buildId":"a3","pid":53904,...}
cdhash a2 3dd91ff4…, a3 c28bb27f…; as1 b4781e08…, as2 0da8f8bd…, as3 44d5bb9f…; s1 7a7497d5…, s2 5dcacf11…; sa1 8eeebae4…, sa2 34c7236e…
```

```
# self-signed, Application Support: same pattern
sa1 install → {"buildId":"sa1","execPath":"~/Library/Application Support/talktalk-s3b/selfbin/talktalk-core"}
sa2 place + kick → {"buildId":"sa2"}, runs = 2; bounce → {"buildId":"sa2"}
sa3 place + bounce → {"buildId":"sa3"}
```

The only AMFI and code-signing log lines for these launches were non-fatal:

```
kernel (AppleMobileFileIntegrity) AMFI: '<build>/TalkTalkS3.app/Contents/MacOS/talktalk-core' is adhoc signed.
amfid <path> not valid: Error Domain=AppleMobileFileIntegrityError Code=-423 "The file is adhoc signed or signed by an unknown certificate chain"
kernel (AppleMobileFileIntegrity) AMFI: [non-fatal] unable to accelerate context: dev.talktalk.spike.s3b.<v>.core | 65285
launchd [gui/501/dev.talktalk.spike.s3b.<v>.core [pid]:] Successfully spawned talktalk-core[pid] because speculative | non-ipc demand
```

`grep -i "constraint|violation|lwcr"` over launchd, xpcproxy, amfid and kernel lines for `s3b` returned
nothing. `launchctl print` showed `properties = runatload` for every job, never `has LWCR` or
`needs LWCR update`. `launchctl print-disabled gui/501` listed no `s3b` entry.

An in-place `cp` over the Application Support binary (same inode, job stopped) also launched as3. It was
tried once only; the recipe still uses copy + rename.

### 10.3 Background Task Management behaviour

- **First bootstrap of a new plist:** BTM creates a `legacy agent` record and posts an advisory notification.
  No approval is needed:
  ```
  BackgroundTaskManagementAgent: Posting advisory notification request: identifier=50C5D421-…,
    body='"talktalk-core" can run in the background. You can manage ba…'
  sfltool: Type: legacy agent (0x10008)  Disposition: [enabled, allowed, notified]  Identifier: 8.dev.talktalk.spike.s3b.adhoc.core
  ```
  For the in-app variant BTM takes the record name from the enclosing app (`Name: TalkTalkS3`). For
  Application Support it shows the bare binary name (`Name: talktalk-core`). The notification text says
  `"talktalk-core"` in both cases.
- **After a rebuild:** BTM checks for a changed executable only when it scans. A scan is triggered by
  bootstrapping a plist that is **new or has a new mtime**. `kickstart -k` and `bootout`/`bootstrap` of an
  untouched plist caused no scan. Proof: the sa3 bounce with an untouched plist logged nothing; after
  `touch` (same bytes) the bounce logged a scan.
- **What a scan does:** it replaces the record of every installed item whose binary changed:
  ```
  registerLaunchItem: checking for an updated legacy agent or daemon item: uuid=CE1F133A-… identifier=8.dev.talktalk.spike.s3b.self.core
  registerLaunchItem: updated item: uuid=07BC529A-…, disposition=[enabled, allowed, not notified], identifier=8.dev.talktalk.spike.s3b.self.core
  Posting advisory notification request: identifier=07BC529A-… body='"talktalk-core" can run in the background…'
  ```
  This held for ad hoc and for self-signed builds (same certificate, s1→s2). The new record stays
  `enabled, allowed`, so the launch is never blocked. The only cost is one more notification per rebuilt
  binary at the next scan. One replaced record (`adhoc.core`) stayed `not notified` with no posting; the
  cause was not found.
- **Confounder:** the `adhoc.core` plist stayed installed (booted out) while the self-signed builds replaced
  the same in-app path. Its record was therefore updated at the later scans too. The Application Support
  variants do not share paths.
- **Uninstall:** `bootout` + removing the plist does **not** remove the BTM record. A later scan (the probe
  bootstrap at 23:54:40) skipped the orphaned records without pruning them. All five remain
  `[enabled, allowed]` (§10.6).
- **Privacy note:** the `sfltool dumpbtm` output and the `backgroundtaskmanagementd` scan logs list every
  app's background items. Scripts must filter them to their own label before printing or storing anything
  (`s3b.sh btm` does).

### 10.4 Prompts and notifications (exact)

- **Approval dialogs:** none in any step. No Settings approval was needed. BTM disposition was always
  `allowed`.
- **Notifications:** advisory only, body `"talktalk-core" can run in the background. You can manage ba…`
  (truncated in the log), identifiers `50C5D421`, `D268790D`, `2A7BCCA9`, `E31EDA36`, `992C06CB`, `CE1F133A`,
  `07BC529A`, `60213260`, `7C1D83AE`, `FB33E605`. One more notification, `"true" can run…`, was for the
  probe. The screen was not captured; the evidence is the BTM agent's log lines.
- **TCC / Gatekeeper:** `syspolicyd` ran a GK scan of the in-app bundle (`GK evaluateScanResult: 2 …
  (team: (null)) (id: dev.talktalk.spike.s3b.adhoc)`), and `tccd` logged an attribution line for it. No
  prompt appeared.

### 10.5 Login (untested)

A logout was not possible. Evidence that points towards the agent starting at login:

- the plist sits in `~/Library/LaunchAgents`, which launchd loads at login;
- `RunAtLoad` starts the core on every bootstrap;
- the BTM disposition is `enabled, allowed`;
- the label is not in `print-disabled`.

Expected, not verified: the login-time load is also a BTM scan, so every binary rebuilt since the last
scan would produce one advisory notification at login. Also untested: the user turning the item off in
System Settings → General → Login Items, `KeepAlive` crash relaunch, overwriting the binary while it runs.

### 10.6 Cleanup state

- **Jobs and plists:** all `s3b` jobs booted out (`launchctl print gui/501 | grep -c s3b` → 0). All five
  plists removed from `~/Library/LaunchAgents`.
- **Application Support:** `~/Library/Application Support/talktalk-s3b/` deleted.
- **Logs and socket:** `/tmp/dev.talktalk.spike.s3b.*.log` and the socket directory removed.
- **Signing identity:** keychains deleted (`/tmp/s3-signing.*` gone). User search list restored to
  `login.keychain-db` only and checked after every build.
- **Build outputs:** `build/` and `shell/target/` removed.
- **Left behind:** 5 orphaned BTM records, `[enabled, allowed]`, for `8.dev.talktalk.spike.s3b.adhoc.core`,
  `.adhocas.core`, `.self.core`, `.selfas.core` and `.probe`. Their plists are gone, so launchd will not
  start anything. Do not reuse these labels. Only `sfltool resetbtm` (all apps) removes them; it was not
  run.

### 10.7 Recommended recipe (development and personal use, no Team ID)

The core binary stays **inside the installed app**, with
`Program = <App>.app/Contents/MacOS/talktalk-core`. Reasons:

- one artifact to replace, no copy step;
- the app's signature seals the core;
- System Settings shows the app name.

Application Support works just as well for launching. It is the fallback if app relocation turns out to be
a problem, at the cost of a copy step and the bare `talktalk-core` name. For signing, use the persistent
self-signed identity (it keeps Keychain access, §3.4). Ad hoc also launches. Labels: `<bundle-id>.core`,
with a separate dev bundle id.

The shell (or `mise` dev task) runs:

```bash
LABEL=dev.talktalk.dev.core                       # release: <bundle-id>.core
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PROG="$APP/Contents/MacOS/talktalk-core"          # resolved from the running bundle, never hard-coded

# install / repair: write the plist only if its bytes differ (a rewrite triggers a BTM scan + notification)
render_plist "$LABEL" "$PROG" >"$PLIST.new"       # Label, Program, ProgramArguments [PROG, serve], RunAtLoad,
                                                  # ProcessType=Standard, KeepAlive per product decision,
                                                  # StandardOut/ErrorPath under ~/Library/Logs/<app>/
if ! cmp -s "$PLIST.new" "$PLIST"; then
  mv -f "$PLIST.new" "$PLIST"
  launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true   # async: wait until `launchctl print` fails
  launchctl bootstrap "gui/$UID" "$PLIST"                    # RunAtLoad starts the core
else
  rm -f "$PLIST.new"
  launchctl print "gui/$UID/$LABEL" >/dev/null 2>&1 || launchctl bootstrap "gui/$UID" "$PLIST"
fi

# update (new app version or dev rebuild at the same path): replace the binary/app atomically, then
launchctl kickstart -k "gui/$UID/$LABEL"          # verified: new build serves; no BTM scan

# uninstall
launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true
rm -f "$PLIST"                                    # BTM record remains (cannot be removed per item)
```

On every start, the shell checks that the plist's `Program` still equals its own bundle path. If the app
moved, it rewrites and re-bootstraps; the user then sees one notification. The shell reports the agent's
state from `launchctl print` and the socket ping. Expect one advisory notification per new binary after a
plist rewrite or at login (inference, §10.5); there are no approvals. When a Team ID exists, switch to
SMAppService as ADR 0001 plans.

### 10.8 Proposed edits (owner decides)

- **ADR 0001 §core:** replace "Persistence … is verified in spike S3b" with "verified in S3b: survives
  rebuilds for ad hoc and self-signed builds, in-app and Application Support paths; no LWCR, no approval;
  each rebuilt binary gets a new BTM record and one advisory notification at the next BTM scan; login
  untested".
- **LESSONS candidates:**
  1. Filter `sfltool dumpbtm` and BTM logs to your own label. They list every app's background items.
  2. Without a Team ID, BTM re-notifies for every changed binary when a plist is added or touched, so do not
     rewrite the LaunchAgent plist on each launch or update.

### 10.9 Reproduce

```bash
cd spikes/s3-core-packaging
S3_BUNDLE_ID=dev.talktalk.spike.s3b.<fresh> S3_EMBED_AGENT_PLIST=0 ./scripts/build.sh adhoc b1
APP=$PWD/shell/target/release/bundle/macos/TalkTalkS3.app
s3b/s3b.sh install dev.talktalk.spike.s3b.<fresh>.core "$APP/Contents/MacOS/talktalk-core"; s3b/s3b.sh ping
S3_BUNDLE_ID=… S3_EMBED_AGENT_PLIST=0 ./scripts/build.sh adhoc b2
s3b/s3b.sh kick <label>; s3b/s3b.sh ping; s3b/s3b.sh bounce <label>; s3b/s3b.sh ping
s3b/s3b.sh state <label>; s3b/s3b.sh btm; s3b/s3b.sh logs 5m
# Application Support: S3_CORE_ONLY=1 ./scripts/build.sh …; s3b/s3b.sh place build/talktalk-core "$HOME/Library/Application Support/talktalk-s3b/bin"
# self-signed: eval "$(scripts/signing-identity.sh create)" … scripts/signing-identity.sh delete "$S3_DIR"
s3b/s3b.sh uninstall <label>; rm -rf "$HOME/Library/Application Support/talktalk-s3b"
```
