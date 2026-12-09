# Development security rules

These rules govern how agents work on this repository. Security requirements for the product itself are defined as specs at step 05.

## S1. Credentials

- Store credentials only in the macOS Keychain. Never in the repo, chat, logs, or commit messages.
- Each coding-agent CLI owns its own login. talktalk code and development work MUST NOT read their credential files.
- On discovering a leak (including in history): stop, report, and let the user rotate.

## S2. Data directories

- Read and write only this repository and explicitly authorized temporary directories.
- Other apps' and agents' directories (`~/Library/Application Support/*`, `~/.claude`, `~/.codex`, `~/.gemini`, `~/.omp`, ...) are off-limits by default. Analysis requires explicit task authorization and is read-only.

## S3. Third-party code and downloads

- Clone or download into a fresh, empty directory. Analyze read-only. Do not run install or build scripts.
- Delete the temporary directory afterwards.

## S4. Network

- Research is read-only. Never publish, submit, or send messages on external services on the user's behalf unless the user asks in the current turn.

## S5. Always require human confirmation

- Irreversible: force-push, deleting data.
- Externally visible: merge, publish, send messages.
- Credentials: reading or writing secrets, using tokens against external hosts.
- Trust configuration: AGENTS.md, hooks, permission settings.
