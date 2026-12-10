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
