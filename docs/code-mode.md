# Code mode and the REPL

Code mode runs a JavaScript program inside [psychoscript](https://github.com/anomalyco/psychoscript),
a confined interpreter with a bytecode VM: programs have no ambient file system, network, process,
timers, or module loader, and the only way out is the host functions the server injects. A run that
waits is saved as bytes and can be resumed in a later process — the same program, the same result.

The REPL at `/code` saves interactive runs, approvals, and logs on the Synara host.

## Code mode in agent chats

Provider sessions that connect to the Synara agent gateway receive three compact tools.
`synara_find_tools` searches the authorized catalog. An exact name returns the input
schema, and `field` pares a large schema down to one argument.
`synara_run_code` composes calls inside one program and returns the value it explicitly
selects. `synara_call_tool` makes a direct call when the provider needs an image result or
an individual operation.

```js
const result = await tools.call("synara_list_projects", {});
if (!result.ok) return result.value;
return result.value.projects.map(({ id, title }) => ({ id, title }));
```

Each call goes through the authenticated gateway for the current turn. It uses the
called tool's capabilities, availability, approvals, and audit trail. Ending the
turn or revoking its credential cancels the program. The gateway exposes only its
existing agent tools to the program. The REPL's workspace and shell globals belong
to interactive REPL runs.

Searches return up to five brief matches. Programs allow up to 24 calls, 16 KiB
of source, and 8 KiB of model-facing result. A tool can return up to 128 KiB to
the program for local filtering. Console logs stay out of the agent result. For
image results, use the direct call.

## REPL host functions

Every capability is a typed async function with a declared policy. Read-only functions run without
a prompt; mutating functions publish an approval card before they touch anything.

| Function                                            | Policy    | Result                                                                                                                                                                                                                                    |
| --------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files.read(path)`                                  | read-only | `{ path, contents, bytes, truncated, version }` — confined to the workspace root, symlinks resolved                                                                                                                                       |
| `files.write(path, contents, { expectedVersion? })` | mutating  | `{ path, bytes }` — creates parent folders; one approval per call; 1 MB per call; with `expectedVersion` it fails with kind `Conflict` when the file changed since that read                                                              |
| `files.list(path = ".")`                            | read-only | `[{ name, kind: "file" \| "directory", bytes }]`, one level                                                                                                                                                                               |
| `git.status()`                                      | read-only | `{ branch, porcelain, clean }`                                                                                                                                                                                                            |
| `git.diff({ staged?, stat? })`                      | read-only | `{ diff }`                                                                                                                                                                                                                                |
| `terminal.run(command, { timeoutMs? })`             | mutating  | `{ command, exitCode, stdout, stderr, timedOut }` — **arbitrary shell as the server user**, not sandboxed: the workspace is only its default directory. It gets an allow-listed environment (no server secrets). A durable job, see below |
| `threads.list()`                                    | read-only | `[{ id, title, status, updatedAt }]`, newest first                                                                                                                                                                                        |
| `threads.get(threadId)`                             | read-only | `{ id, title, status, updatedAt, messageCount }` \| `null`                                                                                                                                                                                |
| `threads.create(title)`                             | mutating  | `{ id, title }` — inherits project, model and runtime mode from the newest thread                                                                                                                                                         |

`console.log/info/warn/error/debug` replace the interpreter's built-ins and stream to the REPL while
the program runs.

### What is and is not confined

Files are confined: paths resolve inside the run's workspace, symlinks are followed and re-checked,
and a write can be made conditional on the version a read returned.

`terminal.run` is not confined and is not presented as such. It runs the command with `/bin/sh -c`
as the same user the server runs as, so it can read anything that user can; the approval card — which
shows the whole command — is the boundary. Because it is a shell, it bypasses `files.write`'s
workspace and `expectedVersion` guards entirely. Commands longer than 4,000 characters are rejected before approval. The job environment is an allow-list
(`PATH`, `HOME`, `USER`, `SHELL`, locale, `TERM`, `TZ`, `TMPDIR`, and the Windows equivalents), so a
program cannot read a credential the server happens to hold by echoing a variable.

### Nothing here is a second execution path

- File reads and writes go through `WorkspaceFileSystem`, the service the editor uses: the same
  root confinement (`resolveRealPathWithinRoot`), the same symlink handling, the same atomic save.
  A path outside the workspace fails with kind `OutsideWorkspace` before any I/O.
- Git runs through `GitCore.execute`, the invocation the Git panel and stacked actions use.
- Threads read the orchestration projection and create through the same `thread.create` command
  the app dispatches.
- A mutating call's consent is the app's existing approval. A decision is accepted only from the
  conversation that raised the run (a run started with a `threadId` refuses a decision naming another
  one) and, over `codeMode.approve`, only from a client currently subscribed to that run's thread
  scope on `codeMode.event` — a client the card never reached cannot answer it. `ProviderService.respondToRequest` routes a
  `codemode:` id exactly like a `computer:` id and passes the responding thread through the same
  check. A decline sticks to the call rather than being re-asked.

## Durability

A run has three things on disk under `<stateDir>/code-mode/`:

```
runs/<runId>/run.json      the record: status, logs, approvals, pending host call
runs/<runId>/snapshot.bin  the interpreter's suspended state (written atomically)
jobs/<jobId>/              a terminal job: job.json (pid), stdout.log, stderr.log, exit.json
```

- **Graceful stop.** `CodeModeService.shutdown()` suspends every live run and writes its snapshot;
  the record becomes `interrupted` with `resumable: true`. On the next boot `initialize()` reconciles
  records left `running`/`waiting` into `interrupted` and reports whether a snapshot survived.
- **Resume.** `codeMode.resume(runId)` loads the snapshot and re-enters the exact host call the
  program was waiting on. An idempotent call (every read, and `files.write` with the same content)
  simply runs again; a `terminal.run` is a `Host.durableFn` whose `wait` re-reads the job's files, so
  a command that was running while the server restarted still reports its real exit status.
- **Terminal jobs are detached** from the server and write their own `stdout`, `stderr` and exit
  status, so they survive the server (not the machine). A command whose process died without an exit
  record reports `JobInterrupted` after a 3 second grace period rather than a fabricated success.
- **Writes can be guarded.** A resumed run whose program computed a write from an older view is the
  one real staleness hazard: `files.read` returns an opaque `version`, and
  `files.write(path, contents, { expectedVersion })` refuses with kind `Conflict` when the file no
  longer matches. Unguarded writes still succeed (a program that means "replace this file" should not
  have to read it first), so a program that cares passes the version.
- **A run that cannot be suspended** (a non-idempotent call in flight) is left `interrupted` without
  a snapshot, and the REPL offers no resume for it instead of a resume that would fail.

Snapshot bytes carry the psychoscript build (package version plus opcodes/prelude hash). A snapshot
written by another build is refused by the interpreter (`SnapshotError`) rather than misread.

## Wire contract

`packages/contracts/src/codeMode.ts`. RPC methods (`WS_METHODS`): `codeMode.catalog`, `codeMode.list`,
`codeMode.get`, `codeMode.start`, `codeMode.cancel`, `codeMode.resume`, `codeMode.approve`,
`codeMode.subscribe`.

`codeMode.subscribe` is a stream scoped by `threadId`; omitting it subscribes to the unthreaded
REPL scope only. Events arrive on the `codeMode.event` channel:

- `run-changed` — the whole run projection. Every other event is a hint; a dropped frame is repaired
  by the next `run-changed`, so the client never has to rebuild a log by replay.
- `log` — one console line (`seq`, `level`, `text`).
- `host-call` — a host function started or settled (`key`, `name`, `status`, `args`).
- `approval` — a consent request was published or resolved.

`start` accepts a client-minted `clientRunId`, so a retried start cannot create two runs. The run
projection never includes snapshot bytes.

## Limits

- Program size 200 KB, 500 log entries, 256 KB of host output, and a 60 second interpreter
  wall-clock budget per run (active time; it counts across resumes).
- `files.write` is 1 MB per call; `terminal.run` caps at 15 minutes.
- Windows terminal jobs go through `cmd.exe` and are **unverified** — the supported path is POSIX.
- The REPL is reachable from the Code item in the app rail, or directly at `/code`.

## Implementation map

| Path                                        | Role                                                        |
| ------------------------------------------- | ----------------------------------------------------------- |
| `packages/contracts/src/codeMode.ts`        | wire schemas                                                |
| `apps/server/src/codeMode/service.ts`       | run lifecycle, suspension, streaming                        |
| `apps/server/src/codeMode/hostFunctions.ts` | the host-function catalog and approval glue                 |
| `apps/server/src/codeMode/hostDeps.ts`      | adapters over the workspace, git, thread and shell services |
| `apps/server/src/codeMode/runStore.ts`      | durable record and snapshot files                           |
| `apps/server/src/codeMode/terminalJob.ts`   | detached, resumable command jobs                            |
| `apps/server/src/wsCodeModeRpc.ts`          | `codeMode.*` handlers                                       |
| `apps/web/src/components/codeMode/`         | the REPL surface                                            |
