# Code mode and the REPL

Code mode runs a JavaScript program inside [psychoscript](https://github.com/anomalyco/psychoscript),
a confined interpreter with a bytecode VM: programs have no ambient file system, network, process,
timers, or module loader, and the only way out is the host functions the server injects. The REPL can
save a suspended program and resume it in a later process.

The REPL at `/code` saves interactive runs, approvals, and logs on the Synara host.

## Code mode in agent chats

The Synara gateway advertises one tool, `synara_run_code`. Pass JavaScript in `code`.
Use `await tools.find("task")` to search up to five authorized operations. An exact
name returns the schema or a field list for large schemas. To inspect one argument,
use `await tools.find("name", "field")`. Call an operation by its exact name.

```js
const result = await tools.call("synara_list_projects", {});
if (!result.ok) return result.error ?? result.value;
return result.value.projects.map(({ id, title }) => ({ id, title }));
```

Each operation uses the current turn's capabilities, availability checks, approvals
and audit path. Ending the turn or revoking its credential cancels the program.
Check what ran before retrying a failed program. Completed actions can persist.
The interactive REPL's workspace and shell globals stay separate.

A program has 60 seconds of active time. When all pending calls await computer,
device or secret approval, the interpreter can pause until a decision or the
approval deadline. It resumes with the remaining time. A program permits 64
searches and calls combined, 16 KiB of source and 8 KiB of JSON output. Each call
can return up to 128 KiB of text for local filtering.
Console logs stay private to the program. Image bytes stay outside the interpreter.
Return `result.images` or the full call result to attach those images to the reply.
The program can collect up to 20 images totaling 10 MiB.

For example, one program can make 14 searches and 50 calls across different
tools. Check each result before starting a dependent action. For computer actions
that support it, set `include_screenshot: false` between checks. Refresh state
after a window or layout change and verify the final result. Stop on failure.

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

A new run saves its workspace root. An omitted root selects the server checkout.
Unknown roots fail, and resuming requires the original workspace to remain available.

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

New REPL runs use a SHA-256 hash of the run id for the directory name. Under
`<stateDir>/code-mode/` the server stores these files.

```
runs/.by-id/<hash>/run.json      status, saved logs, approvals and file write receipts
runs/.by-id/<hash>/snapshot.bin  suspended interpreter state, when available
jobs/.by-id/<hash>/             terminal job metadata, output and exit status
```

Older runs stay in their original directories. The server checks the stored run id
before loading them.

- **Server stop.** During a graceful shutdown the server tries to save a snapshot
  of each live run. A forced quit can leave a run without a snapshot. After a restart,
  the server reports these runs as `interrupted`. Resume requires a saved snapshot.
  Unanswered approvals expire when execution stops. Resuming asks again for unanswered calls.
  Replaying a thread creation uses the same thread and command ids.
- **Resume.** `codeMode.resume(runId)` consumes the snapshot once before re-entering
  the suspended call. Reads can run again. A completed file write returns its saved
  result, preserving later edits. An unconfirmed write raises `InterruptedWrite`.
  A terminal job reads its existing output and exit files. If the process dies
  before saving another snapshot, the previous snapshot cannot be replayed.
- **Terminal jobs.** A detached supervisor runs each approved shell command and records
  its output and exit status. A command can keep running after a server crash or restart,
  even when the interpreter cannot resume. Its original timeout still applies (two minutes
  by default, up to 15 minutes). If the supervisor disappears without an exit record,
  waiting for the result raises `JobInterrupted`.
- **Cancellation.** You can cancel a running command after a restart. Cancelling the
  interpreter writes a stop request for its terminal jobs. The supervisor processes
  that request asynchronously. Check `terminalStatus` before repeating a command.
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

For interrupted or cancelled runs with approved terminal jobs, the optional
`terminalStatus` field describes the jobs separately from the interpreter.

- `running` means a command can still be active.
- `cancelling` means a stop was requested and exit is pending.
- `stopped` means the supervisor confirmed that all jobs stopped.
- `unconfirmed` means a result is missing or the supervisor could not verify that the
  process tree stopped. Check the host before running the command again.

## Limits

- Program size 200 KB, 500 log entries, 256 KB of host output, and a 60 second interpreter
  wall-clock budget per run (active time; it counts across resumes).
- `files.write` is 1 MB per call; `terminal.run` caps at 15 minutes.
- Windows terminal jobs go through `cmd.exe` and are **unverified** — the supported path is POSIX.
- The REPL is reachable from the Code item in the app rail, or directly at `/code`.
