# Core daemon lifecycle acceptance

Bun launched the compiled core and connected over its owner Unix socket on
macOS arm64. A TypeScript supervisor initiated restarts. The three registered
processes were detached `/bin/cat` stand-ins. A separate SIGTERM check verified
the registered PID's start time and read a fresh reply from its pipe after the
core exited. This establishes survival for that process only.

The Rust tests use the in-memory LaunchctlPort for write and restart counts.
The last command prints both counters. The multi-service print.fixture is a
reconstruction using S3b excerpt values and synthetic adjacent services.
It tests parser filtering without capturing other applications' data.

```sh
bun test apps/core/src/daemon/e2e-lifecycle.test.ts
bun test apps/core/src/daemon/acceptance.test.ts
cargo test --locked -p talktalk-shell --lib inv_daemon_ -- --nocapture
```

| Measure                               | Observed                   |
| ------------------------------------- | -------------------------- |
| Rust fake plist writes after install  | 0 in 40 cycles             |
| Exactly one process serving           | 20 of 20 concurrent starts |
| Three registered cat processes alive  | 4 of 4 trials              |
| TypeScript supervisor SIGKILL repairs | 5 of 5                     |
| Foreign environment keys              | 0                          |
| Rust fake restarts per version pair   | 1 in each of 10 trials     |

The drain limit is 8 seconds. Core logs rotate at 5 MB with 25 MB total.
The launchd output file is truncated at startup above 5 MB.

Real launchd behaviour and login notifications require owner observations.
The results above do not establish either.
