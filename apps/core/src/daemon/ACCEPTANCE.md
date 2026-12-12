# Core daemon lifecycle acceptance

The compiled core and owner Unix socket ran on macOS arm64. A local supervisor
substituted for launchd. The plist and version cases used the native in-memory
LaunchctlPort. Rebuild the Rust tests before running the Bun suite in a fresh checkout.

```sh
cargo test --locked -p talktalk-shell --lib --no-run
bun test apps/core/src/daemon/e2e-lifecycle.test.ts
bun test apps/core/src/daemon/acceptance.test.ts
```

| Measure                              | Observed                   |
| ------------------------------------ | -------------------------- |
| Plist writes after installation      | 0 in 40 cycles             |
| Exactly one process serving          | 20 of 20 concurrent starts |
| All three registered stand-ins alive | 4 of 4 trials              |
| Automatic SIGKILL repairs            | 5 of 5                     |
| Foreign environment keys             | 0                          |
| Automatic restarts per version pair  | 1 in each of 10 trials     |

The drain limit is 8 seconds. Core logs rotate at 5 MB with 25 MB total.
The launchd output file is truncated at startup above 5 MB.

Real launchd behaviour and login notifications require owner observations.
The results above do not establish either.
