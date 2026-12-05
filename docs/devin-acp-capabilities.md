# Devin ACP capability matrix

Empirical capability reference for the Devin CLI's ACP surface (`devin acp`),
probed against version **3000.15.14** (agentInfo name `affogato`) on Linux.
Evidence classes: **probe** = observed in a live/stdin-JSON-RPC session,
**static** = observed in CLI help output or binary strings, **unverified** =
plausible but not confirmed. Re-run `bun scripts/devinAcpProbe.ts` when the CLI
updates; do not assume these rows hold across versions.

## Session and lifecycle

| Capability                                     | Version    | Support observed                                                                     | Evidence                                                   | Consequence for Synara                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------- | ---------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ACP protocol version                           | 3000.15.14 | `1`                                                                                  | probe                                                      | Baseline ACP transport works.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `session/load` (resume)                        | 3000.15.14 | yes                                                                                  | probe (`loadSession: true`)                                | Resume is native; transcript replay behavior is version-dependent.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `session/list`                                 | 3000.15.14 | yes                                                                                  | probe (`sessionCapabilities`)                              | Session inventory is available.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `session/close`, delete, additionalDirectories | 3000.15.14 | yes                                                                                  | probe (`sessionCapabilities`)                              | Workspace dir grants can grow post-start.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `session/fork`                                 | 3000.15.14 | **absent**                                                                           | probe: JSON-RPC `-32601 Method not found`                  | No native fork; thread fork must stay import-based.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `session/set_model`                            | 3000.15.14 | **absent**                                                                           | probe: `-32601`                                            | Use the `model` config option channel instead.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `session/share`, `session/revert`              | 3000.15.14 | `-32601` as bare methods; **revert unlocks as a capability**                         | probe                                                      | `/share` stays a slash command. Advertising `cognition.ai/revert` in `clientCapabilities._meta` makes the server negotiate `cognition.ai/revert`, `revertHistoryRewound`, and `revertByUserMessageId`, and the binary exposes a `cognition.ai/revert/execute`/`listSteps`/`preview` method surface. The exact request shapes are unprobed; Synara does not wire revert yet.                                                                                                                |
| Slash commands                                 | 3000.15.14 | 123 commands incl. `/compact` `/share` `/handoff` `/fast` `/goal` `/recap` `/rename` | probe (`available_commands_update`, with icons/categories) | Command discovery is real; dispatch is prompt-text based.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `cognition.ai/sessionShare` capability flag    | 3000.15.14 | present in initialize `_meta`                                                        | probe                                                      | A share extension may exist beyond slash commands; exact method unverified. Native prompt `/share` is the working surface. In a 3000.16.16 disposable probe, `/share` after one completed turn returned an `app.devin.ai/local/conversation-shares/lcs-*` URL that served HTTP 200; `/share` before any ordinary turn answered “Nothing to share yet”. Passing `cognition.ai/persistOnCreate` makes the new session visible to `session/list`, but share still requires real turn content. |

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

## CLI inventory surface

| Capability                             | Version    | Support observed | Evidence | Consequence for Synara                                                                                                                                                                |
| -------------------------------------- | ---------- | ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `devin skills list --json`             | 3000.15.14 | yes              | static   | Machine-readable skill inventory exists.                                                                                                                                              |
| `devin mcp list --json`                | 3000.15.14 | yes              | static   | Machine-readable MCP inventory exists.                                                                                                                                                |
| `devin plugins list`                   | 3000.15.14 | no `--json`      | static   | Plugin inventory needs filesystem parsing of the CLI plugin cache.                                                                                                                    |
| `devin doctor --json`                  | 3000.15.14 | yes              | probe    | Wired into provider health: failing checks degrade the instance to warning; warnings surface as a settings-row message. Probed with `--process-model in-process` so no daemon starts. |
| `devin update` / `migrate` / `sandbox` | 3000.15.14 | present          | static   | Update/migrate operations exist but are interactive-ish; probe carefully.                                                                                                             |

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
- Review-agent model selection mechanism for `--agent-type review`.
- Whether `thought_level`/`speed` config writes mid-turn affect the active turn
  or only subsequent ones.
