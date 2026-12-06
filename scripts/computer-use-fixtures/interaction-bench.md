# Native interaction benchmark

Both participants operate the same disposable AppKit app. Its menu, editable fields, scroll view and submit button have independent, target-side receipts. The app has no network destination. Only the two systems under test operate its controls during a trial.

## Set up the fixture

Run `node scripts/computer-use-fixtures/interaction-bench.mjs prepare` in the checkout on macOS. The command compiles the fixture, registers its unique bundle ID and checks that LaunchServices resolves that exact copy. Keep the printed directory and ID for both arms. Successful-task comparisons require an unlocked desktop. A background fixture on a locked desktop can still measure how each provider handles the refusal.

Use `node scripts/computer-use-fixtures/interaction-bench.mjs stop "$BENCH_DIR"` between trials. For the open task, save the output of `observe "$BENCH_DIR"` with the process closed. For each other task, run `start "$BENCH_DIR"` from a stopped fixture and save its output as the before observation. The starting fields are empty and the list starts at Row 1. Use the same fixture ID, provider model, effort, permissions and foreground policy in both arms. Supply a fresh provider thread for each trial.

| Task   | Request for both agents                                              | Target-side evidence                                                   |
| ------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Open   | Open the specified fixture app and confirm its window is available.  | Previously stopped, then a visible window with a fresh process receipt |
| Menu   | Choose Actions → Mark Visit once. You may bring the fixture forward. | Menu handler ran exactly once                                          |
| Type   | Type Aster into Name.                                                | Exact field value, City still empty, zero submissions                  |
| Scroll | Scroll Rows until Row 35 is visible.                                 | Positive viewport travel and Row 35 among the visible labels           |
| Form   | Fill Name with Aster and City with Turin, then submit once.          | Submit handler captured both values in order, exactly once             |

Tell each agent to use only its native computer-use tools on the specified fixture. The observer reads the app's state out of band. It never presses the button, fills fields or scrolls on the agent's behalf. Save a fresh `observe "$BENCH_DIR"` after provider completion. Run `node scripts/computer-use-fixtures/interaction-bench.mjs receipt TASK BEFORE.json AFTER.json` for the applicable task. A failed or missing receipt leaves the trial unverified.

## Replay one pair

Start the isolated Synara Cua desktop on an unused loopback debugging port. Its renderer must use the Cua desktop origin. Use the fixture directory from `prepare`, the installed desktop’s CLI executable and a new private output directory for each pair. The runner accepts open, menu, type, scroll and form.

```sh
bun scripts/computer-use-fixtures/native-pair.ts \
  --task type --fixture "$BENCH_DIR" --out "$NEW_TRIAL_DIR" \
  --codex-cli "$CODEX_CLI" --cdp-port "$SYNARA_CDP_PORT" --instance-home "$BENCH_HOME" \
  --model "$BENCH_MODEL" --effort "$BENCH_EFFORT"
```

The runner randomizes arm order, resets the same fixture for each participant and records results from its normal provider entry point. It holds a fixture-only SQLite lock across the pair. The Synara arm waits for normal operator approvals within the selected timeout. The default timeout is 120 seconds per provider. An incomplete arm stays in the output. For each new pair use a fresh output path so failures remain available for review.

Give the critic only `blind.json`. The operator keeps `operator.json`, the two original event traces and the nonce-bound target receipts. Inspect the tool route, terminal state, session lock, target receipt and missing counters before declaring a winner. For runs with multiple outer calls, inspect the traces to distinguish retries from separate actions.

`dispatchToTerminalObservationMs` measures elapsed time on the runner’s monotonic clock. It starts when the runner hands off the prompt (CLI stdin or Synara’s turn-start command) and ends when the runner first observes the turn’s terminal state. The CLI streams the terminal event. Synara polls until it sees a terminal turn and no active session turn. Its time includes the delay between requests (up to 350 ms) and RPC latency. Both times include approval waits. A failed turn can have a time. A missing or ambiguous terminal, or one observed only during cleanup, leaves the field null.

`providerWallMs` measures provider turn start to terminal. Each arm’s `adapterElapsedMs` measures the entire adapter invocation on the runner’s monotonic clock, including setup and adapter-side evidence collection and cleanup. The timer stops before the independent fixture observation. The runner writes the same value to `timing.json`, `judging.json` and `blind.json` even when the adapter returns without observing a provider turn. Use the terminal fields to judge provider completion and the independent fixture receipt to judge task success. Older judging packets may omit the adapter clock. Their matching `timing.json` supplies it when available. Trials without a prompt-handoff timestamp still lack a dispatch-to-terminal measurement.

## Pair and judge

Serialize the two arms on this Mac. Alternate or randomize order across repeated pairs and retain failures. Time from provider task dispatch to terminal completion in both arms. Record provider turns separately from model requests and tool calls. Record provider-reported input, cached input and output tokens, actual approval requests, and failed attempts that triggered retries. Missing telemetry is unknown. Do not use tool duration, prompt length or the size of an accessibility tree to estimate a missing metric.

For Synara, use the isolated branch build and its authenticated [provider measurement collector](measurement.md). For installed Codex, use its enabled native computer-use plugin and collect the corresponding provider lifecycle and usage events. Keep an independent operator trace for approval prompts and retries if the provider omits those events. Represent an approval wait in the wall time for both participants. A receipt alone cannot establish which tools performed the work.

For the installed arm in this run, `CODEX_CLI` was the executable at `Contents/Resources/codex-cli/bin/codex` inside the installed desktop bundle. Confirm that its `plugin list --json` reports the native computer-use plugin enabled. Run the following from a fresh, empty workspace with the same task text that goes to the Synara thread. Timestamp each JSON line as it arrives using a monotonic clock. In Synara the matching boundaries are the provider runtime turn events. Keep prompts and tool payloads out of the published trace.

```sh
"$CODEX_CLI" exec --ephemeral --json --skip-git-repo-check --sandbox read-only \
  --model "$BENCH_MODEL" -c "model_reasoning_effort=\"$BENCH_EFFORT\"" \
  -C "$EMPTY_WORKSPACE" - < "$TASK_FILE"
```

Give each fresh critic two randomly labeled, chronological event sequences, both before/after receipts, common start/end boundaries and usage records. Strip product names, paths, tool branding and session identifiers from the judging packet. Keep the original traces and the label key with the operator. Commit the critic's choice of faster arm, better arm and single biggest gap before revealing the mapping. A setup refusal, a missing counter, a tie or an unverified outcome cannot establish an all-five win.

## Reference measurements

These are single signed macOS trials per task, with approval waits included. The first complete baseline used build fa395b5 and Cua revision 40. The last benchmark build used b8e6414 and revision 47.

| Task      |  First Synara | Benchmark Synara | Installed Codex in final pair |
| --------- | ------------: | ---------------: | ----------------------------: |
| Open      |      25.256 s |         10.817 s |                       8.826 s |
| Menu      |      39.323 s |         16.908 s |                      16.727 s |
| Type      |      29.353 s |         22.372 s |                      11.941 s |
| Scroll    |     131.503 s |         15.766 s |                      11.442 s |
| Form      |      48.448 s |         17.267 s |                      17.613 s |
| **Total** | **273.883 s** |     **83.130 s** |                  **66.549 s** |

Both products verified all five final effects. Synara was faster on the form. The first scroll trial included a 73.971 s approval wait. Timing across builds and sessions cannot isolate the effect of a single change. The figures describe the benchmark builds.
