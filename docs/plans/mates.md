# Mates in Synara (Beta label)

Status: in progress on `claude/synbot-to-synara-03d285` (Synara) and `claude/synbot` (SynaraIOS).
Decided with the founder on 2026-11-05. HoloBot (`~/Developer/holobot`) is the UI and behaviour
reference; Synara's Hubs engine is the orchestration it runs on.

## Rename from SynBot (2026-12-09)

SynBot became **Mates** (the main mate is **SynMate**) before any release shipped it, so migrations
148–150 were renamed in place (`bot_*` tables are now `mate_*`; ids and order unchanged). A
development or test home that already ran the SynBot branch has the old 148–150 recorded: on
start Synara asks to back up and replay them, which creates empty `mate_*` tables and a new main
Hub and leaves the old `bot_*` tables unread. Reset such a home (delete its `state.sqlite*`) or
accept the prompt; release homes are at 147 or below and unaffected.

## Product

Mates work directly in chat, reuse existing threads, start isolated tasks or delegate to each
other. The mate that received the request gives one recap.

- **Mate**: a role with a scope. Name, mascot (shape + color), role line, instructions, scope
  (projects: all or a list; optional path globs), engine (any provider that can mount the Synara
  gateway, plus model and options), autonomy (`auto` | `ask`), pinned skills, pinned tile.
- **SynMate**: the main mate. Seeded once, scope all projects, cannot be removed, uses the Synara
  logo as its mascot, runs on a strong model the user picks. It can involve specialists.
- **Mate chat**: a persistent conversation with approval-required access. It can use its tools
  directly in a verified workspace. Separate repository tasks run in their own worktrees.
- **Task**: a worker thread a mate started. Opens in the right dock.

## Decisions

| Topic                    | Decision                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data model               | A mate is a Hub (project kind `group`) with a row in `mate_profiles`. Coordinator thread = mate chat, workers = tasks. Same queue, health ladder, memory and Library.                                                                                                                                                                                                                                         |
| Rollout                  | Stable, with a Beta label. Every host requires Synara Alto (Pro), read from the server's shared Pro decision (`proEntitlement.ts`, as the design canvas does: a confirmed plan stays through an Account API outage until its paid period ends plus 72 h), except the Canary and Dev desktop flavors, where Mates are free. Hosts with no desktop flavor (the CLI) require Alto too. Stopping work never does. |
| Existing Hubs            | Untouched. Hubs keep running next to mates; a mate is a Hub that only the Mates page lists, and the Hubs UI skips it.                                                                                                                                                                                                                                                                                         |
| Naming                   | New surface uses mate vocabulary on the wire (`mates.*`). Physical SQL tables keep their names; migrations are additive. `projectAgent.*` stays for Hubs.                                                                                                                                                                                                                                                     |
| Delegation               | Any mate chat may delegate to any other mate: a message into the target mate's chat that carries the original human request (provenance), tracked in `mate_delegations`. Workers cannot spawn.                                                                                                                                                                                                                |
| Caps                     | Depth 3, 4 delegations per turn, no cycles (a mate already in the chain cannot be asked again), one active task per mate (rest queued), 3 tasks across all mates (setting 1–8).                                                                                                                                                                                                                               |
| Control over other chats | Full read, write, steer and stop on every Synara thread when the mate's turn is rooted in a human message. Turns started by reports, wakes or automations need the user's Yes. Every intervention is labelled in the target chat; a global Stop exists; a setting turns "control without asking" off.                                                                                                         |
| Memory                   | Per mate (the Hub memory) plus SynMate's global memory; SynMate's context includes every mate's role, scope and memory index.                                                                                                                                                                                                                                                                                 |
| Recap                    | One recap per request (default) or one line per task, chosen in Settings. Failures report at once.                                                                                                                                                                                                                                                                                                            |
| Engines                  | Any gateway-capable provider, models from live discovery. New mates default to an economy model of their provider.                                                                                                                                                                                                                                                                                            |
| Scope                    | Guides routing and is told to the mate; a task that touched files outside the scope shows a warning, never blocks.                                                                                                                                                                                                                                                                                            |
| Creation                 | Templates (Frontend, Backend, QA, Docs, iOS, the three-mate crew), pinned skills, project-scan suggestions, proposals from use ("Save as a mate?"), and adding a folder that is not a Synara project yet (offers `git init` when needed).                                                                                                                                                                     |
| Autonomy                 | Per mate, default `auto`. `ask` turns an incoming delegation into a Start / Not now card.                                                                                                                                                                                                                                                                                                                     |
| Approval rules           | "Always allow for <mate>" on a command approval keeps that exact command (trimmed only) for the mate; later requests in its chat or tasks are approved once, with a line in the thread. Codex and Claude command approvals only, never file, network, MCP or tool requests. Removed from the mate sheet.                                                                                                      |
| Merge proof              | Off by default (Settings). When on: Merge enabled only with required checks green on the current head and the PR up to date with its base (behind → update branch, wait, ask); red flags always shown; merge only from the user's press.                                                                                                                                                                      |
| Periodic check-ins       | Hub events, explicit timed check-backs and watches in the mate chat.                                                                                                                                                                                                                                                                                                                                          |
| Long threads             | Provider compaction.                                                                                                                                                                                                                                                                                                                                                                                          |
| Desktop UI               | HoloBot layout and components, Synara skin (`text-ui` tokens, themes). Mascots ported; no WebGL rim or dither. Rail item `mates` has a Beta label. Panel: pinned tiles, My mates rows with status dots. Main: mate thread. Task opens its worker thread in the right dock.                                                                                                                                    |
| Transcript               | HoloBot transcript shell (bubbles, cards, live line, folded work) with Synara internals (ChatMarkdown, end-follow scroll). Mate threads show replies, delegation lines, task cards, choice cards and recaps; no tool rows.                                                                                                                                                                                    |
| Composer                 | Synara's composer in a pill variant.                                                                                                                                                                                                                                                                                                                                                                          |
| iPhone                   | TabView Mate / Threads (sidebar-adaptable on iPad), full mirror including mate editing and Merge. Hidden when the host has no Mates.                                                                                                                                                                                                                                                                          |

Out of v1: proactive GitHub (guardian), limit hand-off / copy mate, periodic check-ins, Live
Activity, WebGL rim and dither.

Only a confirmed missing plan returns `SUBSCRIPTION_REQUIRED`. A signed-out host returns
`SIGN_IN_REQUIRED`. If the host has no usable confirmation and billing is still pending or
unreachable, Mates and Inbox recaps return `BILLING_PENDING` or `BILLING_UNAVAILABLE`.
Clients can retry the list and stream without replaying user actions. An outage never extends
the last confirmed period. Turning off renewal alone leaves access through the paid period.

## Architecture

### Storage (additive)

- `mate_profiles(project_id PK → project_agent_configs, kind 'main'|'mate', role, mascot_shape,
mascot_color, scope_json, autonomy, pinned_skills_json, pinned, created_at, updated_at)`.
- `mate_delegations(id PK, request_id, root_id, depth, from_project_id, from_thread_id,
from_turn_id, to_project_id, to_thread_id, message_id, brief, source_messages_json, state,
result_summary, created_at, started_at, settled_at)`.
- `mate_settings(singleton)`: recap mode, control without asking, merge proof, max parallel tasks,
  fresh-start marker.
- `mate_approval_rules(project_id, request_kind 'command', command, created_at)` (migration 149):
  one row per mate and exact command.

### Server

- `apps/server/src/mates/`: `MateService` (profiles, roster, settings, delegations, cards,
  merge proof) built on `ProjectAgentService` (the Hub engine).
- Gateway tools (mate chats only): `synara_mates_list`, `synara_mate_delegate`,
  `synara_mate_delegations`, `synara_mate_propose`, `synara_mate_suggest`, `synara_mate_add_project`,
  `synara_mate_workspace` (linked project status) and `synara_mate_request_pr` (existing worker).
  Existing thread tools gain the full-control rule for mate principals.
- Provenance: a delegation message resolves to the original human messages when the target mate
  starts Hub work from it.
- Settlement: a delegation settles when the target mate is idle and every work item started from
  the delegation's turns is terminal; the report (the target's last reply plus task outcomes) is
  posted into the requester's chat, which wakes it.

### Web

- Route `/mates` (+ `/mates/$mateId`), rail item `mates`, panel mate list, ported transcript,
  composer pill, mate sheet with templates, Settings → Mates.

### iOS (SynaraIOS)

- Swift mirrors of `mates.*`, TabView Mate / Threads, mate list, mate thread, cards, editor, Merge.

## Done when

On an isolated development instance with real providers, on the Mac and the iPhone simulator: "add X to
the frontend and test it" → SynMate routes to Frontend → Frontend delegates to QA → worktrees →
one recap → proof card when enabled. `bun run fmt:check`, `lint`, `typecheck`, affected tests and
`migrations:check` pass; then one PR to `main`.
