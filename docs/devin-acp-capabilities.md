# Devin ACP capability matrix

Empirical capability reference for the Devin CLI's ACP surface (`devin acp`),
probed against version **3000.15.14** (agentInfo name `affogato`) on Linux.
Evidence classes: **probe** = observed in a live/stdin-JSON-RPC session,
**static** = observed in CLI help output or binary strings, **unverified** =
plausible but not confirmed. Re-run `bun scripts/devinAcpProbe.ts` when the CLI
updates; do not assume these rows hold across versions.

## Linux startup sample, 3000.16.16

Six independent CLI processes were started with disposable `HOME` and `XDG_*` directories
and no inherited credentials. All six runs created, listed, and loaded the same session ID
within each process.

| ACP request    | Median |        Range |
| -------------- | -----: | -----------: |
| `initialize`   | 417 ms | 215–1,231 ms |
| `session/new`  | 207 ms |   153–317 ms |
| `session/load` |  20 ms |      7–42 ms |
| `session/list` |   6 ms |       2–9 ms |

The timings measure raw RPCs against an empty local session. They exclude inference and the
Synara adapter's resume replay window. Use `scripts/devinAcpProbe.ts` without `--turn` to
repeat the protocol sample.

On Linux with Devin 3000.17.16, six authenticated Synara adapter runs alternated the current
on-demand authentication with an experimental explicit authentication before fresh session
creation. Each run used the same account, an in-process CLI, and separate workspaces and XDG
directories. The current path opened in 8.36–9.58 seconds (median 8.72); explicit auth opened
in 8.15–8.96 seconds (median 8.51). Both returned 161 models, and every run reopened its own
session ID in 1.41–1.51 seconds. The sample did not establish a consistent startup gain from
changing authentication order.

For a pinned `swe-2-1-high` variant on the same Linux CLI, bypassing model discovery moved
the time before launching ACP from 729–764 ms to 0.3–11.7 ms across three authenticated
opens with each implementation. The first session in each disposable profile opened in 9.04 s and
8.02 s, respectively. Every session reported `swe-2-1-medium` as its live model UID.
The probes sent no prompts.

A local Bun benchmark of the pre-consumer ACP event buffer fed 2,560 synthetic events
into the 2,048-event capacity. The median of seven batches (50 iterations each) dropped
from 7.87 ms to 0.061 ms per burst when Synara reused the bounded live queue. This
isolates in-memory buffering and excludes ACP transport and session startup.

## Session and lifecycle

| Capability                                     | Version    | Support observed                                                                     | Evidence                                                   | Consequence for Synara                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------- | ---------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ACP protocol version                           | 3000.15.14 | `1`                                                                                  | probe                                                      | Baseline ACP transport works.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `session/load` (resume)                        | 3000.15.14 | yes                                                                                  | probe (`loadSession: true`)                                | Resume is native; transcript replay behavior is version-dependent.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `session/list`                                 | 3000.15.14 | yes                                                                                  | probe (`sessionCapabilities`)                              | Session inventory is available.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `session/close`, delete, additionalDirectories | 3000.15.14 | yes                                                                                  | probe (`sessionCapabilities`)                              | Workspace dir grants can grow post-start.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `session/fork`                                 | 3000.15.14 | **absent**                                                                           | probe: JSON-RPC `-32601 Method not found`                  | No native fork; thread fork must stay import-based.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `session/set_model`                            | 3000.15.14 | **absent**                                                                           | probe: `-32601`                                            | Use the `model` config option channel instead.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `session/share`, `session/revert`              | 3000.15.14 | `-32601` as bare methods; **revert unlocks as a capability**                         | probe                                                      | `/share` stays a slash command. Advertising `cognition.ai/revert` in `clientCapabilities._meta` makes the server negotiate `cognition.ai/revert`, `revertHistoryRewound`, and `revertByUserMessageId`. The revert extension is not wired in Synara.                                                                                                                                                                                                                                        |
| Slash commands                                 | 3000.15.14 | 123 commands incl. `/compact` `/share` `/handoff` `/fast` `/goal` `/recap` `/rename` | probe (`available_commands_update`, with icons/categories) | Command discovery is real; dispatch is prompt-text based.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `cognition.ai/sessionShare` capability flag    | 3000.15.14 | present in initialize `_meta`                                                        | probe                                                      | A share extension may exist beyond slash commands; exact method unverified. Native prompt `/share` is the working surface. In a 3000.16.16 disposable probe, `/share` after one completed turn returned an `app.devin.ai/local/conversation-shares/lcs-*` URL that served HTTP 200; `/share` before any ordinary turn answered “Nothing to share yet”. Passing `cognition.ai/persistOnCreate` makes the new session visible to `session/list`, but share still requires real turn content. |

In an isolated Linux probe, Devin 3000.16.16 advertised the standard
`sessionCapabilities.additionalDirectories` capability. `session/new` accepted explicit roots,
and `session/list` returned them. `session/load` activated the complete supplied list and kept
only the primary working directory when the list was omitted. Synara forwards additional roots
from explicit local Devin session-start inputs on both creation and recovery after negotiation.
The project-level provider allowlist still governs multi-folder project chats.

On Linux with Devin 3000.18.13, a second ACP process observed the Synara adapter
create a session with two extra directories, reopen it with only the second, then
reopen it with neither. Only the primary directory listed that ID. The observer saw
`_meta["cognition.ai/isLocked"]` switch from true to false after each adapter stop.
The owning process can report false for its own session, so interpret the flag
from the caller's perspective.

An isolated Devin 3000.16.16 process listed two persisted sessions created by an earlier
process using the same disposable profile. `session/list` with `{ cwd }` returned only the
session for that directory. Each entry carried `sessionId`, `cwd`, `title`, `updatedAt`, and
`_meta`. `session/load` reopened the selected ID in the new process.

With Devin 3000.18.13 on Linux, a fresh process listed 56 empty, persisted local
sessions across two directories. Following `nextCursor` returned all 50 distinct
IDs in the first directory and all six in the second. Adding a trailing slash to
the first directory returned zero results, as did querying the parent. Preserve
the exact `cwd` used at creation across pages. The first and last sessions in
each directory reopened in 14.55–17.53 ms per raw `session/load` request.

In three additional runs per path, Devin 3000.18.13 accepted the same kind of
empty session by ID with the original directory, a trailing slash, a symlink,
or a different directory. After closing and restarting the CLI, the listed
directory remained the original in all 12 cases. A successful `session/load`
alone therefore does not establish that a session belongs to a project.

In a separate Linux test with Devin 3000.18.13, the native CLI's
`devin list --format json` reported the same IDs and directories as ACP
`session/list`. The CLI fields were `id` and `working_directory`, corresponding
to `sessionId` and `cwd` in ACP. Both sessions received the same accented title
through the native `/rename` command. The Synara adapter reopened the parent
project's session by ID. After shutdown, the parent and nested project each
listed only their own original session with the title intact.

For a larger Linux inventory on 3000.18.13, `devin list --format json`
returned only 50 of 106 empty sessions. ACP returned 50, 50 and 6 rows
in three requests totaling 7.33 ms on an initialized process. A second
directory had 11 sessions and both lists contained all 11. A missing
entry in the CLI output is insufficient evidence of a deleted session.

Run the inventory checks below from the repository root. The workspace check uses
a separate observer process and a disposable local profile. The pagination
check creates 51 empty sessions in one directory and one in a nested
directory in a disposable profile. It reopens a later-page ID through
the adapter and verifies the full inventory again from a fresh process.
Only the title check sends local `/rename` commands via `session/prompt`.
These checks do not exercise an import picker or restore a populated transcript.

```sh
SYNARA_DEVIN_INVENTORY_PROBE=1 bun run --cwd apps/server test src/provider/Layers/DevinAdapter.cli.test.ts
```

Devin 3000.18.13 rejected three missing local IDs with code `-32016`,
`cognition.ai/errorKind: session_not_found` and `cognition.ai/retryable: false`.
The same process then loaded a valid ID without creating a replacement.
Synara only considers a cursor missing when the local ACP client attributes the
error to `session/load` or `session/resume`. Initialization, authentication and
unattributed errors preserve the cursor even if the error text matches.
For reopen errors, Synara checks the structured kind before falling back to the
legacy message `Failed to load session data`. A retry hint other than boolean
`false`, when present, prevents a fresh start without the saved cursor.

A second process opening a busy local session on Linux with Devin 3000.18.13
received `-32015` (`session_locked`, retryable). In three isolated runs,
the lock persisted after a successful `session/close` while the creator
was still running. All three IDs reopened after the creator exited.
In five separate crash probes,
the second process loaded the same ID after the first was killed and reaped.
The median raw load took 30.56 ms. These sessions had no turns.

To exercise missing IDs, lock contention and graceful handoff through the
Synara adapter with a locally installed Devin CLI, run the following from the
repository root. It uses a temporary profile and sends no prompts.

```sh
SYNARA_DEVIN_ACP_PROBE=1 bun run --cwd apps/server test src/provider/Layers/DevinAdapter.cli.test.ts
```

With Devin 3000.17.16, a separate ACP client authenticated, completed a turn, and closed its
session. The Synara adapter reopened the same session ID in a new process in 2.08 seconds.
The next turn returned the exact identifier from the earlier response in 4.22 seconds. This
probe passed the native session ID directly to the adapter; it did not exercise the import picker.

Devin 3000.17.16 negotiated all three revert capabilities with
`clientCapabilities._meta["cognition.ai/revert"] = true`. After two authenticated read-only
turns in a disposable workspace, `_cognition.ai/revert/listSteps` with `{ sessionId }` returned
one step per prompt. Each step included `stepId`, `stepNumber`, `kind`, `userMessageId`,
`revertTargetNodeId`, `forkTargetNodeId`, and `summary`.

The probe passed the second prompt's `stepId` with `sessionId` to both
`_cognition.ai/revert/preview` and `_cognition.ai/revert/execute`. Preview reported empty
`fileActions`, `irreversibleWarnings`, and `conflicts`. Execute returned a `forkedSessionId`
and empty `outcomes`. Listing the original session's steps again returned only the first
prompt, with its original step ID.

A second authenticated probe used a temporary Git repository and a tracked text file. The
second prompt edited the file. Preview returned one entry in `fileActions` with `path`,
`kind`, `diffStats`, and `currentContent`. It reported zero conflicts or irreversible warnings.
Execute returned one outcome and a fork ID, restored the original file content, and left
only the first step in the original session. The native operation can therefore change both
the worktree and conversation history. Synara's transcript-only rollback and its
checkpoint-based file restoration need to keep their distinct semantics.

In a separate run, a manual edit to the same file after the second prompt made preview
return zero file actions and one conflict with `path`, `expectedHash`, `actualHash`,
`description`, and `diffStats`. Preview preserved the manual content. The probe stopped
before execute on conflict. The contents of the returned fork and Synara's transcript
reconciliation still need verification.

With Devin 3000.17.16 on Linux, both local ACP and `devin acp --cloud` answered
`initialize` with protocol version 1 and returned a list from `session/list` scoped
to a disposable directory. Both advertised `session/load`. The Cloud probe made
only those two requests. Creation, prompt delivery, resume, and teardown of a
running Cloud session remain unverified.

Slash-command discovery reuses an active session's catalog only when the thread,
profile, directory, launcher, environment, and local or Cloud target match.
Directory matching uses the same path resolution as session startup, so a
trailing separator or `/.` does not trigger another discovery process. Symlinks
are not followed to combine catalogs.

On Linux with Devin 3000.18.13, eight runs per adapter version queried an
already open local session by its exact path and then by an equivalent path.
The first equivalent lookup (alternating which suffix came first between
batches) dropped from a median of 146.8 ms to 0.195 ms for 22 commands. This
excludes session startup, inference, and subsequent discovery cache hits.

A transport failure invalidates the live catalog immediately, including reads
already in flight while the runtime error waits for delivery. A cache miss
without a matching catalog uses the local in-process discovery probe.
The probe uses the merged adapter and profile environment for both the launch
and the cache key. Explicitly repeating inherited values reuses the catalog,
while switching credentials or workspaces starts a separate probe.
Overlapping forced refreshes for the same discovery key share one new probe.
An earlier ordinary lookup can finish for its original callers but cannot
overwrite the refreshed catalog.

On Linux with Devin 3000.18.13, three batches of six concurrent forced
refreshes in a temporary profile returned the same 22 commands per request.
The median batch time fell from 1,363 ms to 568 ms, with one ACP runtime
created per batch instead of six. These measurements include probe startup
and teardown and exclude cached reads from prior batches.

Native skill discovery shares concurrent forced refreshes for the same
workspace, provider instance, executable and environment. A caller leaving
does not cancel discovery while another caller still needs the result.
Failed inventories remain uncached.

On Linux with Devin 3000.18.13, five batches of six concurrent forced skill
refreshes in a temporary project returned the same two entries per request.
The median batch took 296.32 ms with one CLI invocation, down from 622.53 ms
with six. A subsequent cached lookup took a median of 0.375 ms. These times
exclude the separate Synara catalog scan and merge.

Concurrent model lookups for one profile share a CLI probe, including its
fallback if discovery fails. A refresh leaves a still-valid catalog available
to ordinary readers. A failed result never replaces it. The last caller
leaving interrupts a pending probe.

On Linux with Devin 3000.18.13 and a temporary signed-out profile, five
batches of six concurrent forced model lookups returned the same three
fallback models and a login error for every request. Median batch time
fell from 2,249.32 ms to 342.40 ms. This measures the signed-out fallback
path, excluding inference and authenticated discovery.

## Configuration and modes

| Capability                    | Version    | Support observed                                                                                  | Evidence | Consequence for Synara                                                    |
| ----------------------------- | ---------- | ------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------- |
| Modes                         | 3000.15.14 | `accept-edits` (Code), `smart` (Smart), `ask` (Ask), `plan` (Plan), `bypass` (Bypass Permissions) | probe    | Full mode matrix mappable onto Synara runtime/interaction modes.          |
| Config options channel        | 3000.15.14 | `session/set_config_option` live channel                                                          | probe    | Live, in-session reconfiguration without respawn.                         |
| `model` config option         | 3000.15.14 | select, 121 values incl. `fusion-*` pairing slugs                                                 | probe    | Live model switching works; fusion pairings are first-class model values. |
| `thought_level` config option | 3000.15.14 | select: low/medium/high/xhigh/max                                                                 | probe    | Effort axis is independent of model choice.                               |
| `speed` config option         | 3000.15.14 | select: standard/ultrafast                                                                        | probe    | Speed axis is independent of model choice.                                |
| `DEVIN_PERMISSION_MODE` env   | 3000.15.14 | **no observed effect** on ACP session mode                                                        | probe    | Do not rely on env for mode control; use the session mode channel.        |
| `DEVIN_MODEL` env             | 3000.15.14 | honored for new sessions when `--model` is absent                                                 | probe    | Inherited env can seed new sessions; explicit `--model` wins over it.     |

With Devin 3000.17.16, an authenticated fixture session advertised only `medium`, `high`,
and `max` for `thought_level`, alongside `standard` and `ultrafast` for `speed`. The CLI
rejected `low` with `-32602`. In a second session, it acknowledged `medium` and `ultrafast`
while the prompt was still streaming and announced both values through
`config_option_update`. The active prompt and a following prompt completed. Their ACP
responses did not identify which settings the inference requests consumed. Synara applies
these settings before sending a new prompt.

In two authenticated 3000.17.16 adapter runs, switching to an advertised model took
227–257 ms and the Synara resume cursor recorded the confirmed UID. In the second run,
a new Devin process reopened the same session and reported the switched UID. The probe
stubbed prompt delivery and did not invoke inference.

An in-memory ACP test covers agents that omit the model from the setup response
and advertise it in a later `config_option_update`. Synara gets the option ID
from the current catalog before sending `session/set_config_option`. The adapter
also uses the option's `model` category when confirming startup aliases, resume,
and in-session switches. The `thought_level` and `speed` selectors likewise write
to the ID advertised for their category. Older catalogs can identify these
selectors by their literal IDs without setting a category.

A local benchmark of normalization and resolution against 161 synthetic model
entries measured a median of 1.132 ms per Fusion selection before reusing the
decoded pairing catalog and 0.757 ms afterward, across nine alternating batches.
The benchmark measures local selection processing and excludes ACP and inference.

In two local Devin 3000.17.16 sessions with `gpt-6-astra-medium` and
`swe-2-flash-medium`, the CLI confirmed effort changes in 412 ms and 366 ms.
Those sessions did not advertise a speed selector. Tests with an ACP fixture
cover speed and effort under alternate option IDs, along with validation before
any write when a requested selector is absent or empty.

Synara checks every applied effort and speed value before sending the prompt.
An explicit config response that omits an applied option fails confirmation.
When a reply is empty and an ACP notification confirms the write, Synara checks
the updated catalog, including previously known options carried forward from
partial notifications.

## Model uid namespaces (verified 2026-12-02)

The live session enum and the CLI discovery catalog (`devin models list`) use
**different, non-composable uid namespaces**:

- Live enum: one entry per family, mostly `<family>-medium` (`swe-2-1-medium`,
  `swe-2-flash-medium`), a few bare (`glm-5-2`, `kimi-k2-6`), some tier-baked
  (`swe-2-high`). Effort is **never** part of the uid.
- Discovery catalog: spawn-time uids that may bake effort (`swe-2-1-low`,
  `swe-2-1-high`) or appear bare (`swe-2-1`).

Consequences, all verified against production failures:

- In-session switches must resolve against the live enum advertised in the
  session-setup/`set_config_option` configOptions payloads; discovery-derived
  uids are rejected with
  `Invalid value ... for session config option "model"`.
- Effort pins apply through the separate `thought_level` axis, never the uid.
- `--model` at spawn accepts the discovery naming; the enum naming is for the
  live channel only.
- In the 3000.17.16 local fixture, spawning `swe-2-1-high` left `thought_level`
  at `high` and advertised `swe-2-1-medium` as the current live model. Synara
  records the live UID in a fresh cursor when it matches the requested selection
  through the announced enum, while retaining the logical family in the session.
- When the local session cursor contains a possible alias for the requested spawn UID,
  reusing it requires confirmation from the loaded session's current model and its live enum.
  The replay quiet window runs during confirmation. Suppressed updates restart the
  window. The existing time limits for draining queued updates still apply.
  Cloud selections apply through the live config channel because cloud startup ignores `--model`.
  If Cloud offers no model values, Synara skips local discovery and only retains a
  selection that exactly matches the current UID. The live current value reported
  on setup or during a turn takes precedence over the last UID saved with the session.

## Compaction completion

After the `/compact` response and queued updates drain, Synara waits for 200 ms
of inactivity, up to two seconds. Tool updates restart that quiet period so
a late failure can still prevent a false success. Both compaction and resume
recheck activity at the next deadline instead of polling every 50 ms.
Stopping the session cancels the pending command or quiet wait. A replacement
session on the same thread cannot inherit the old compaction result.
If the caller is interrupted or the command times out before Synara can
confirm the outcome, Synara retires that transport and keeps the session
recoverable. An explicit `cancelled` response from Devin leaves it usable.

With an empty temporary profile on Linux, Devin CLI 3000.18.13 returned
`end_turn` before sending a separate `Nothing to compact.` display message.
That response alone does not prove that context was reduced. The following
opt-in test sends only `/compact` on an empty session. It interrupts the
Synara caller at the native response, checks that the adapter has retired
the session and reloads the same ID. It does not test cancellation during
model inference.

```sh
SYNARA_DEVIN_COMPACT_PROBE=1 bun run --cwd apps/server test src/provider/Layers/DevinAdapter.cli.test.ts
```

## Spawn surface (`devin acp` flags)

| Flag                                              | Version    | Support observed                              | Evidence          | Consequence for Synara                                                            |
| ------------------------------------------------- | ---------- | --------------------------------------------- | ----------------- | --------------------------------------------------------------------------------- |
| `--agent-type summarizer\|review\|codemap`        | 3000.15.14 | yes                                           | static (`--help`) | Review/codemap/summarizer sessions are spawnable per-instance.                    |
| `--model`                                         | 3000.15.14 | yes, new sessions only                        | static + probe    | Resume ignores `--model`; cursor model must match or be switched live.            |
| `--refusal-fallback` (repeatable)                 | 3000.15.14 | yes                                           | static            | Fallback chains configurable per instance.                                        |
| `--cloud`                                         | 3000.15.14 | yes; **ignores `--agent-type` and `--model`** | static            | `--model` is dropped; agent-type/process-model/sandbox conflicts are rejected.    |
| `--process-model daemon\|in-process`              | 3000.15.14 | yes                                           | static            | in-process default; daemon opt-in.                                                |
| `--sandbox` / `--verbosity` / `--permission-mode` | 3000.15.14 | **rejected** (exit 2)                         | static            | Sandbox/verbosity are env-only channels (`DEVIN_SANDBOX`, `DEVIN_VERBOSITY` 0-3). |

## Metadata and turn semantics

| Capability                                                | Version    | Support observed                                                                     | Evidence | Consequence for Synara                                                                                            |
| --------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------ | -------- | ----------------------------------------------------------------------------------------------------------------- |
| `cognition.ai/planFilePath`                               | 3000.15.14 | per-session absolute path in `session/new` **and** `session/load` `_meta`            | probe    | Deterministic plan-file correlation; primary proposed-plan source.                                                |
| `cognition.ai/midTurnPrompts`                             | 3000.15.14 | `true` in `agentCapabilities._meta`                                                  | probe    | Mid-turn `session/prompt` accepted; steering is implementable. Exact steer-vs-queue semantics partially verified. |
| `cognition.ai/isPlanFileEdit` / `cognition.ai/isExitPlan` | 3000.15.14 | `true` flags on plan-file write / exit-plan-mode tool calls                          | probe    | Plan lifecycle is observable in the update stream.                                                                |
| `cognition.ai/inferenceToolName`                          | 3000.15.14 | present on tool calls (grep, read, write_plan, exit_plan_mode, find_code_context, …) | probe    | Tool identity is observable; see the fast-context row for the retrieval labeling path.                            |

**Correction (3000.15.14, capability-negotiation probe):** an earlier revision of this
matrix claimed fast context was indistinguishable from ordinary search. That was wrong:
the claim came from a probe client that never advertised the feature. Fast context is gated
behind the `cognition.ai/fastContext` client capability sent in `initialize`
`clientCapabilities._meta`. With the capability set, retrieval runs as dedicated
`find_code_context` tool calls (SWE-grep subagent, parallel) that carry
`cognition.ai/fastContext` JSON meta with the search term. Without it the agent silently
falls back to plain `grep`. Synara advertises the capability on every Devin session and
prefixes fast-context tool titles in the transcript.

Operational follow-up (3000.16.16): capability negotiation alone does not make the
first search proactive. In a seeded probe, the unmodified prompt used ordinary search;
the same prompt with an explicit fast-context instruction produced `find_code_context`
updates carrying `cognition.ai/fastContext` metadata. Synara therefore includes that
instruction once in the private host-context block delivered at the start of each Devin
session. Local sessions also pass `cognition.ai/persistOnCreate` in `session/new` meta so
`session/list` can see them before the first resume/share flow.
| `additionalWorkspaceDirs` / `isLocked` / `lockHolderPid` / `daemon/sessionStatus` | 3000.15.14 | present in session `_meta` | probe | Lock/ownership introspection available for health surfacing. |

On CLI **3000.16.16**, a native `/goal` prompt uses a single text block.
Prepending a host-context block sent the same command through inference.
The native command publishes `cognition.ai/goal` in a `session_info_update`
with an objective and a status such as `running`, `complete`, or `cleared`.
Synara checks completion for the matching active goal before scheduling another turn.

The structured context breakdown arrives in the `cognition.ai/contextUsage`
metadata on the native `/context` reply. Ordinary turns report usage through
`usage_update` and the prompt response. Synara refreshes the breakdown when
the session is idle after publishing turn completion.

Devin 3000.18.2 advertised `/session-stats` in a fresh, unauthenticated local ACP session.
The command returned one assistant message about the empty session and ended the turn
without tool requests. Synara sends it as a single text block, preserving any pending
transcript restoration and host instructions for the next ordinary turn.

In an isolated Linux session on Devin 3000.18.13, `/session-stats`, `/rename` with a
disposable title, `/context`, and `/help` each returned `end_turn`. With revert negotiated,
`_cognition.ai/revert/listSteps` remained empty after each command. Preview rejected an
unknown step with `-32602`. The probe did not execute a revert.

In plan mode Synara skips the initial and final plan file reads for standalone
`/session-stats` and `/context` inspections. Task commands such as `/goal` retain both reads.

## CLI inventory surface

| Capability                             | Version    | Support observed | Evidence | Consequence for Synara                                                                                                                                                                |
| -------------------------------------- | ---------- | ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `devin skills list --json`             | 3000.15.14 | yes              | static   | Machine-readable skill inventory exists.                                                                                                                                              |
| `devin mcp list --json`                | 3000.15.14 | yes              | static   | Machine-readable MCP inventory exists.                                                                                                                                                |
| `devin plugins list`                   | 3000.15.14 | no `--json`      | static   | Plugin inventory needs filesystem parsing of the CLI plugin cache.                                                                                                                    |
| `devin doctor --json`                  | 3000.15.14 | yes              | probe    | Wired into provider health: failing checks degrade the instance to warning; warnings surface as a settings-row message. Probed with `--process-model in-process` so no daemon starts. |
| `devin update` / `migrate` / `sandbox` | 3000.15.14 | present          | static   | Update/migrate operations exist but are interactive-ish; probe carefully.                                                                                                             |

With Devin 3000.17.16 on Linux, a Synara adapter benchmark made four simultaneous cold
model queries across three profile keys sharing one test account. The median time for
the batch dropped from 2.28 seconds to 0.83 seconds across three runs of each version.
Each query returned 57 model families. The duplicate reused the first query's result,
and a later cache hit took about one millisecond.

## Local review sessions

In an authenticated Linux probe with Devin 3000.17.16, `--agent-type review` opened
with `swe-2-high` by default. Adding `--model swe-2-1-medium` selected that live UID.
Both sessions reopened with their original model. The explicit-model session also
reopened in a process without `--agent-type`, but ACP did not report the resumed
agent type. Synara carries an explicitly selected local agent type through the resume
cursor, including live model switches. Changing the default agent type of the same local
provider instance leaves that cursor usable when its other launch options and credentials
still match. These probes opened sessions without inference.

## Unverified rows — do not build on these without a probe

- Cloud session lifecycle semantics (detach vs cancel vs VM termination).
- ~~Exact mid-turn steering semantics~~ **verified 2026-12-01**: a second
  `session/prompt` sent mid-turn is steered in place — the agent incorporates
  the correction into the active turn (post-steer tool calls comply), the turn
  does not end early, and both prompt requests resolve together with
  `end_turn` when the shared turn completes. Holds for plan-mode prompts
  carrying `_meta.mode` and the plan-mode prefix too. The capability is
  advertised unconditionally in `agentCapabilities._meta` — no client opt-in
  needed. Note: whether the agent _incorporates_ a steer versus wrapping up is
  the model's behavioral choice, not a transport guarantee.
- Whether `thought_level`/`speed` config writes mid-turn affect the active turn
  or only subsequent ones.
