# Core service on macOS

The main WebView alone has these commands. The host derives paths from the running app.
The dev label is `dev.talktalk.shell.dev.core`, the release label is `dev.talktalk.shell.core`.

| Command                        | Behaviour                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `install_or_repair`            | First launch installs the bundled service. After a move, choose repair. A changed plist may produce a macOS background notification. Retry a bootout timeout manually.                           |
| `start` (IPC `core_kickstart`) | 启动 starts a stopped service. After a duplicate start, the original PID keeps serving.                                                                                                          |
| `stop`                         | SIGTERM drains for up to 8 seconds. Lanes stay alive. The shell shows its disconnected state.                                                                                                    |
| `update`                       | With `staged: true`, promote the signed sibling `talktalk-core.next` by rename. Otherwise restart the installed build. A forced restart returns `forced: true`.                                  |
| `status`                       | Report installation, sync, PID, runs, program and last exit. Negative exit values represent signals.                                                                                             |
| `uninstall`                    | Present the returned lane IDs and resubmit the exact confirmed list. Cancellation ends the flow. The control directory, logs and macOS background record remain.                                 |
| `detect_path`                  | Propose login PATH directories and tools. Only submit a confirmed list via `settings.update`. Enter paths manually on timeout.                                                                   |
| `version_check`                | Read the last welcome decision. The native bridge compares versions. The main window receives `daemon-banner` for a restart or manual action. Protocol mismatch uses the existing channel error. |

The binary is `Contents/MacOS/talktalk-core`. The job lives in
`~/Library/LaunchAgents/<label>.plist`. In `~/Library/Application Support/talktalk`,
`settings.json` holds the validated environment and `restart-<app>_<running>.json`
records an automatic attempt before any signal. Never remove a record to trigger a retry.
Under `~/Library/Logs/talktalk`, `core.log` rotates at 5 MB with 25 MB total.
The core truncates `launchd.log` on startup above 5 MB.

The main-only `daemon_banner` command reads retained installation errors and
startup failure counts under `~/Library/Logs/talktalk`. The files are
`install-failure.json` and `last-failure.json`. Successful repair or readiness
clears the corresponding file. After three identical startup failures, or if
the counter cannot be written safely, automatic retries stop. Fix the reported
problem before choosing 启动. Installing the other build first requires removing
the existing service because both builds use the same control directory.
