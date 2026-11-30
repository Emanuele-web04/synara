# Import redesign: one engine for projects, single chats and onboarding

> **For the executor (Opus 5.5, xhigh).** Read `AGENTS.md` first, then this file, then the code it
> points to. Line numbers were taken at commit `e4556f38b` (2026-11-30) and will drift: locate by
> symbol name. Do not commit, push or open a PR unless asked. Designs live in the Paper file
> **"Synara — Import redesign (projects, threads, onboarding)"** (tavole A–E).

## 1. Goal

Importing from Claude Code and Codex must need **zero guessing**. The user never picks an account or
a folder by hand to make an import succeed: Synara finds where a conversation lives (which store on
disk, which account, which folder) and shows it. Three entry points share one server engine:

1. **Import projects** (dialog, redesigned).
2. **Import one chat** (command palette, redesigned).
3. **Onboarding step** that offers the recent projects in one click.

Non-goals: cloud-only conversations, reconstructing tool activity in imported history, importing
from providers other than Claude Code and Codex through the new path (Cursor, Droid, OpenCode and
OMP keep today's paste-an-ID flow), any change to transcript scrolling or follow behaviour.

## 2. How it works today (verified in code)

| Area                  | Where                                                                                             | Behaviour                                                                                                                                                                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project discovery     | `apps/server/src/orchestration/projectImportRoute.ts` `listProjectImports`                        | Scans every enabled Codex/Claude provider instance plus the default (`projectImportSources.ts` `resolveProjectImportSources`), concurrency 2, caches projects and sessions in server memory for 30 min (`CATALOG_TTL_MS`).                                                                                                  |
| Grouping              | `projectImportCatalog.ts` `buildProjectImportCatalog`                                             | Session `cwd` → canonical path → Git root (worktrees roll up to the main checkout) unless an existing Synara project or a declared Codex root is more specific. Sorted by title A–Z.                                                                                                                                        |
| Account binding       | `projectImportRoute.ts` `importProject`                                                           | The copy is created in, and continues with, the instance the session was found in. Stores shared by several instances are attributed to the default.                                                                                                                                                                        |
| Native copy           | `provider/Layers/ProviderService.ts` `importExternalThread`                                       | Forks the native conversation (never resumes the original), records a durable origin (`projectImportRepository`), idempotent on retry. Runtime mode `approval-required`.                                                                                                                                                    |
| Missing folder        | `ProjectImportProjectCard.tsx`                                                                    | Free-text path field plus Browse on desktop. No suggestion.                                                                                                                                                                                                                                                                 |
| Single chat           | `apps/web/src/components/Sidebar.tsx` `handleImportThread` → `orchestration/importThreadRoute.ts` | User picks an account, pastes a raw ID. Web creates a thread in the **currently active project**, then the server validates.                                                                                                                                                                                                |
| Onboarding            | `apps/web/src/onboarding/OnboardingDialog.tsx` welcome step                                       | A secondary button opens the same dialog. No detection, no numbers.                                                                                                                                                                                                                                                         |
| Second Claude account | `provider/claudeEnvironment.ts` `claudeIsolatedHomePath`                                          | A non-default Claude instance without an explicit home gets an isolated home under `<stateDir>/provider-homes/claude/<scope>`. It only contains sessions Synara created there. Sessions made with the `claude` CLI live in `~/.claude` (or wherever `CLAUDE_CONFIG_DIR` pointed) and show up under the **default** account. |

## 3. Root causes

### 3.0 Non-default Claude accounts cannot be imported at all (found by code reading, not executed)

`ClaudeAdapter.forkThread` refuses every copy whose destination is not the plain default account:

```ts
const requiresScopedSessionStore =
  (input.modelSelection?.instanceId !== undefined && input.modelSelection.instanceId !== "claudeAgent") ||
  claudeOptions?.homePath !== undefined || claudeOptions?.environment !== undefined;
if (!liveSource && requiresScopedSessionStore) → "A stopped account-scoped Claude session cannot be forked safely through the default SDK store…"
```

The three steps of the copy (`getSessionMessages`, `forkSession`, `restoreClaudeImportedCopyDates`)
all run inside the server process, which only sees the default store. `importProject` sends the
source account's `instanceId` and options, so a conversation discovered in a second Claude account,
or in a default account with a custom home or environment, is listed and then fails at the copy.
`projectImportRoute.test.ts` has no non-default Claude case. **Confirm in Phase 0, fix in Phase 1.**

### 3.1 Why single-chat import fails most of the time

| #   | Cause                                                                                                                                                                                                                                                                                  | Evidence                                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| RC1 | Destination project is whatever is active, not the project the session belongs to.                                                                                                                                                                                                     | `Sidebar.tsx` `handleImportThread`: `currentProjectShortcutTargetId`.                               |
| RC2 | The user must guess the account. The server only looks inside the chosen instance's store; the error never says "found in another account".                                                                                                                                            | `importThreadRoute.ts` `ensureClaudeThreadImportable`: second lookup uses the same `historicalEnv`. |
| RC3 | Claude lookup is `getSessionInfo(id, { dir: cwd })` with `cwd` = project root. A session started in a subfolder, a worktree or a symlinked path fails with "exists, but not for this workspace". The cwd-reconciliation helper `resolveImportedProviderThreadContext` excludes Claude. | `importThreadRoute.ts`, branch `provider === "codex" \|\| "droid" \|\| "opencode" \|\| "omp"`.      |
| RC4 | Two engines, two semantics. Single import **resumes the original** Claude session (`{ resume: externalId }`) in `full-access` with no origin ledger. Project import makes an **independent copy** in `approval-required` with a ledger.                                                | `providerResumeCursorForImport` vs `importProject`.                                                 |
| RC5 | Raw UUID only: no search by title, no recents, no parsing of `claude --resume <id>` or a `.jsonl` path. Title becomes "Imported Claude session abcd1234".                                                                                                                              | `SidebarSearchPalette.tsx` import mode; `handleImportThread`.                                       |
| RC6 | Thread is created before validation and deleted on failure.                                                                                                                                                                                                                            | `handleImportThread` try/catch.                                                                     |

### 3.2 Why the project dialog is hard to use

| #   | Problem                                                                                                                                                                                                                                                          | Evidence                                                                                                                                     |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| U1  | Sources are provider kinds, not accounts. Which store and which path were scanned is never shown; the account appears only as a badge on non-default threads after expanding.                                                                                    | `ProjectImportPanel.tsx` provider chips; `ProjectImportProjectCard.tsx` `accountLabel`.                                                      |
| U2  | Scanning needs a manual "Find projects" click.                                                                                                                                                                                                                   | `ProjectImportPanel.tsx` `scan`.                                                                                                             |
| U3  | 520 × 640 px dialog with nine stacked blocks; only the project list scrolls. Source errors and the failures list are unbounded non-scrolling siblings and can squeeze the list to nothing. **Scroll bug not reproduced yet: reproduce before fixing** (Phase 0). | `ProjectImportDialog.tsx` `max-h-[min(640px,85dvh)] max-w-[520px]`; `ProjectImportPanel.tsx` failures `<ul>`.                                |
| U4  | Everything is preselected and sorted A–Z, so the default action imports every conversation ever made, one at a time under a single global lock.                                                                                                                  | `ProjectImportPanel.tsx` `setSelected(...)`; `projectImportCatalog.ts` final sort; `projectImportRoute.ts` `imports.withLock("imports", …)`. |
| U5  | Expanding a project renders all its threads. No cap.                                                                                                                                                                                                             | `ProjectImportProjectCard.tsx` `visibleThreads.map`.                                                                                         |
| U6  | After 30 min or a server restart every import fails with "Refresh the project list before importing".                                                                                                                                                            | `importProject` cache check.                                                                                                                 |
| U7  | Hard-coded English strings bypass i18n.                                                                                                                                                                                                                          | `ProjectImportPanel.tsx` "Import failed. Try again."; `logic.ts` "Untitled conversation".                                                    |
| U8  | The whole catalog (all threads of all projects) is one RPC result; the transport envelope is bounded (history pages are capped at 1 MiB for that reason). Large histories risk the limit.                                                                        | `ListProjectImportsResult`; `docs/project-import.md`.                                                                                        |

## 4. What T3 Code does (pingdotgg/t3code @ `2c2748ac`, read-only study)

| Capability                                                       | T3 Code                    | Synara today              | Action                          |
| ---------------------------------------------------------------- | -------------------------- | ------------------------- | ------------------------------- |
| Scan Claude `projects/*/*.jsonl`, Codex rollouts + state SQLite  | yes                        | yes                       | keep                            |
| Multi-account via provider instances, homes deduped              | yes (by inode)             | yes (by source key)       | keep; show it in the UI         |
| Account shown on candidates                                      | no                         | badge only                | **do better: source rail**      |
| Default selection = recently active (30 days, ≥ 3 threads, repo) | yes                        | no (selects all)          | **adopt**                       |
| Group clones by Git remote                                       | yes                        | no (by folder)            | optional, display-only grouping |
| Budgeted discovery, newest first, `truncated` flag               | yes                        | no                        | **adopt**                       |
| `expectedWorkspaceRoot` guard against stale scan                 | yes                        | cache key only            | **adopt** via re-resolve        |
| First-run wizard step with import                                | yes ("Find my projects")   | button only               | **adopt, auto-detected**        |
| Re-entry from Settings → Projects                                | yes                        | palette, banner, settings | keep                            |
| Single external session import                                   | no (ACP only)              | yes, fragile              | **fix (our edge)**              |
| Relink moved folder                                              | no (silently dropped)      | yes, manual               | keep + suggest                  |
| Per-item errors, progress, stop/retry                            | counts only                | yes                       | keep                            |
| Native independent copy, paged history                           | no (200 messages replayed) | yes                       | keep                            |

T3 files worth reading for ideas only (do not copy code): `apps/server/src/project/AgentSessionScanner.ts`,
`AgentSessionImporter.ts`, `apps/web/src/onboarding/projectImport.logic.ts`.

## 5. Target design

One engine: **the project-import pipeline is the only way Claude Code and Codex conversations enter
Synara.** A single chat is a project import with one thread key. The legacy `importThread` route
keeps serving Cursor, Droid, OpenCode and OMP only.

```
sources (accounts + their store path)
   └─ discovery (budgeted, newest first)
        └─ catalog (project = canonical folder; thread keeps source cwd + account)
             ├─ Import projects dialog   (many)
             ├─ Import one chat palette  (lookup by id / command / path / title → one)
             └─ Onboarding step          (recommended subset)
```

Rules the UI must make visible: a project **links the existing folder**; a chat **becomes an
independent copy**; a copy **continues with the account whose store it was found in**.

## 6. Phases

Each phase is independently shippable. Finish server phases before the web phases that need them.

### Phase 0 — Reproduce and baseline (no product change)

- Start an isolated instance (`/verify` skill; separate home and ports per `AGENTS.md`). Never use
  or reset the user's database.
- Build fixtures: two Claude config dirs (default + one instance with explicit `homePath`), one
  Codex home, sessions in a project root, a subfolder, a Git worktree, a deleted folder, and a
  project with 300+ sessions.
- Reproduce and record: (a) the scroll failure in the dialog (window height, number of rows, state
  with failures listed); (b) each RC1–RC3 failure with its exact error text; (c) catalog payload
  size and scan time for the large fixture.
- Output: a short findings note in the PR description. If the scroll bug has a cause other than
  U3, fix that cause.

### Phase 1 — Server: session lookup and single-chat import through the engine

Files: `packages/contracts/src/projectImport.ts`, `orchestration.ts`, `rpc.ts`, `ipc.ts`;
`apps/server/src/orchestration/projectImportRoute.ts`, `projectImportSources.ts`;
`apps/server/src/provider/claudeProjectImport.ts`, `codexProjectImport.ts`; `apps/web/src/wsNativeApi.ts`.

0. **Make the Claude copy account-aware (fixes 3.0).** For an import whose account has its own
   store, run read → fork → restore-dates in the existing short-lived child process with that
   account's environment (extend the `runClaudeSessionQueryInChildProcess` pattern in
   `importThreadRoute.ts` with a fork method; `restoreClaudeImportedCopyDates` already accepts
   `configDir`). Never mutate `process.env`. Keep the refusal for ordinary (non-import) forks of
   stopped scoped sessions unless the same path proves safe for them. Add route and adapter tests
   for: non-default instance, default with `homePath`, default with `environment`.
1. New RPC `orchestration.findProjectImportSessions({ query, limit })`.
   - `query` accepts: a session/thread UUID, `claude --resume <id>` / `claude -r <id>`,
     `codex resume <id>`, an absolute path to a transcript file, or free text (title match).
     Parsing lives in one pure function in `packages/shared` with unit tests.
   - ID path is a **fast lookup across every source**, not a full scan: Claude via
     `findClaudeSessionTranscriptPath` + `readTranscriptMetadata` per source home; Codex via its
     state store by thread id. Empty query returns the most recent sessions across sources.
   - Each hit returns: provider, `providerInstanceId`, account label, **source home display path**,
     source `cwd`, resolved project (`key`, title, `workspaceRoot`, `existingProjectId`,
     `directoryExists`), `alreadyImported` with the existing `threadId`, title, dates, message count
     when cheap.
   - The project is derived by running the hit through `buildProjectImportCatalog` so single-chat
     and bulk import can never disagree about the folder.
   - A session found in several stores returns one hit per store, default account first.
2. `importProject` must survive a cold cache: extend `ImportProjectInput` with an optional
   `session: { provider, providerInstanceId, externalId }`. On cache miss re-resolve that one
   session (and its project) instead of failing with "Refresh the project list". Keep the
   `sourceHome` revalidation. Bulk import sends it too, which removes U6.
3. Allow an explicit destination project for a single chat: optional `projectId` on
   `ImportProjectInput`, accepted only when that project's canonical root contains the session cwd
   or the user relinked the folder. Otherwise reject with a specific error.
4. Thread creation uses the session's real title and dates (already true in `importProject`).
5. Web: `handleImportThread` stops calling `thread.create` + `importThread` for `codex` and
   `claudeAgent`. Delete the Claude and Codex branches from `importThreadRoute.ts` once nothing
   calls them (`ensureClaudeThreadImportable`, `importClaudeThreadHistory`,
   `importCodexThreadHistory`, the `codex` arm of `resolveImportedProviderThreadContext`). Keep the
   exported Claude child-process helpers; `projectImportRoute.ts` and `projectImportSources.ts`
   import them. No permanent old/new dual path.

Acceptance: with the Phase 0 fixtures, pasting the ID of a session that lives in the non-default
store, in a subfolder, or in a worktree imports on the first try into the right project and account,
from any active project, including when no project exists yet. Importing the same ID twice returns
`already-present` and navigates to the existing thread. Errors name the cause (folder missing,
account disabled, conversation still running) and never ask the user to pick an account.

Tests: extend `projectImportRoute.test.ts`, `projectImportCatalog.test.ts`,
`projectImportSources.test.ts`; new tests for the query parser; update `importThreadRoute.test.ts`
for the removed branches.

### Phase 2 — Server: catalog that the new UI needs

1. `ListProjectImportsResult.sources[]` gains: `sourceHome` (display form with `~`), `sessionCount`,
   `projectCount`, `enabled`, `sharedWith` (labels of other accounts using the same store).
   Disabled non-default accounts are **listed but not scanned** so the UI can offer "Enable".
2. Per project: `lastActiveAt`, `threadCount`, `importedCount`, `worktreeCount`, `recommended`,
   `suggestedWorkspaceRoot` (missing folder only: an existing directory with the same basename next
   to a known project root or matching the Git remote; never guess beyond that).
   `recommended` = active in the last 30 days and has at least one conversation not yet imported.
   Keep the rule in one pure function with tests.
3. Sort by `lastActiveAt` descending.
4. Bound the payload (U8): return at most the 20 newest threads per project plus counts; add
   `orchestration.listProjectImportThreads({ projectKey, cursor })` for the rest. A project selected
   as a whole imports all its threads server-side by key range, not only the loaded page: add
   `ImportProjectInput.threadKey` semantics or a `listProjectImportThreadKeys` call so the client
   queue stays one item per request (progress and Stop keep working).
5. Budgeted discovery: newest first, a per-source cap, and a `truncated` flag per source that the UI
   states plainly.
6. Give history loading its own lock key so reading older messages of an imported chat is not
   blocked by a running batch (`loadProjectImportHistory` shares `"imports"` today). Keep one native
   copy at a time.

Acceptance: the 300-session fixture returns a result well under the envelope limit; recommended
selection matches the rule; a disabled account appears with `enabled: false` and no scan error.

### Phase 3 — Web: Import projects dialog (Paper tavola A, defaults from C)

UI change explicitly requested and **variant A chosen by the user** (2026-11-30): sources rail +
projects, with the recommended projects preselected and older ones listed unselected. Tavole B and C
are reference only.

- Scan starts when the dialog opens. No "Find projects" button; "Aggiorna" re-scans.
- Left rail: one row per source = provider + account name + store path + count, with a checkbox
  that filters the list. Disabled account row offers "Attiva". Scan errors appear on the row.
- Right pane: search (project, folder, or conversation ID → uses Phase 1 lookup), filter chips
  Recenti / Tutti / Archiviati, project rows with fixed lanes (checkbox, name + path, status, count,
  chevron). Status is one of: Nuovo progetto, Aggiunge a `<project>`, Già importato, Cartella
  spostata + "Individua cartella" (prefilled with `suggestedWorkspaceRoot`).
- Expanded project: thread rows with account dot + label and date, 20 at a time with "Mostra altre".
- **Layout contract that fixes scrolling:** header and footer are `shrink-0`; the body is the only
  `min-h-0 flex-1 overflow-y-auto` region in each pane; progress and failures render inside the
  footer area with their own bounded height. Dialog about 1040 × 660 px, `max-h-[85dvh]`, falls back
  to a single column under `sm`.
- Footer: selection summary, the "folders stay, copies continue in their account" line, Cancel,
  primary "Importa N progetti". While running: progress, current item, "Stop after current",
  then "Retry failed (n)".
- Reuse, do not rebuild: `Dialog*`, `Checkbox`, `Collapsible*` + `disclosureMotion`, `Input`,
  `Button`, `Badge`, `ProviderIcon`, `ensureNativeApi().dialogs.pickFolder`. Split
  `ProjectImportPanel.tsx` into panel + sources rail + list + footer; keep `logic.ts` as the pure
  selection/queue module and move the recommended-selection logic there.
- Typography: `text-ui*` tokens only (`uiFontSize.test.ts`). No `has-*` stacked with `*:`
  (`hasSelectorVariants.test.ts`). Every string through `~/i18n`, including the two hard-coded ones.
- Virtualization only if Phase 0 measured a need; the 20-row cap is the first answer.

Tests: `logic.test.ts` (recommended selection, queue, relink), update
`ProjectImportPanel.browser.tsx` (auto-scan, source filter, scroll region reachable with 60
projects and 10 failures, relink with suggestion). Follow the test-isolation rules in `AGENTS.md`.

### Phase 4 — Web: Import one chat (Paper tavola D)

- Replace the palette `import` mode in `SidebarSearchPalette.tsx`: one input, debounced
  `findProjectImportSessions`. Empty input lists recent sessions from other tools.
- One hit → a resolved card: title, Account (label + store path), Cartella (source cwd, marked
  "sottocartella"/"worktree" when it is not the project root), Progetto (auto, with "Cambia").
  Enter imports via `importProject` and navigates to the thread.
- Several hits (same ID in several stores, or a title search) → a list; choosing one shows the card.
- Missing folder → the card shows "Individua cartella" and "Solo cronologia".
- Other providers: one row "Altri agenti (Cursor, Droid, OpenCode, Oh My Pi)" opens today's
  account + ID form unchanged, backed by the legacy route.
- Keybinding `sidebar.importThread` and the palette action keep their names.

Tests: update `SidebarSearchPalette.browser.tsx`; `threadImport.test.ts` keeps covering the legacy
targets only.

### Phase 5 — Onboarding step (Paper tavola E)

- New step `import` in `resolveOnboardingSteps`, placed after `agents`, present only when at least
  one Codex or Claude provider is connected. Start the scan in the background once providers are
  detected; the step is skipped silently when nothing is found or the scan fails.
- Screen built with the existing `OnboardingScreen`: statement "N progetti sono già su questo Mac",
  source tiles (account, count, store path), preview of the recommended projects, primary
  "Importa i N recenti", secondary "Scegli quali" (opens the Phase 3 dialog), Back/Continue as on
  the other steps. Importing keeps the first-run gate open (`markEngaged`) exactly as today and
  shows progress in place; failures do not block Continue and are listed with Retry.
- Remove the welcome-step secondary button once the step exists (one entry point in the tour).
- Existing installations keep the announcement card and the palette/settings entries.

Tests: onboarding step resolution unit tests; a browser test for found / none / scan-error.

### Phase 6 — Continue with another account, extra folders

Provider investigation done by code reading on 2026-11-30 (nothing executed). Result:

| Case                                                | Feasible?                                     | Why                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Codex, accounts over the **same base `CODEX_HOME`** | Yes, cheap                                    | Accounts are overlays sharing one session store (`continuationIdentity.ts`, identity `codex:shared-v2:<generation>:<base home>`). Choosing another such account is only a different `instanceId` in `modelSelection`.                                                                                                                                  |
| Codex, accounts with **different homes**            | No                                            | The copy is `thread/fork` inside one home's app-server. Crossing homes means copying rollout files and state-DB rows by hand. Do not build.                                                                                                                                                                                                            |
| Claude, **any other account**                       | Probably, needs one live test                 | Transcripts are plain JSONL under `<configDir>/projects/<dir>/<id>.jsonl`; store identity is just the path (`claudeAgent:<storageRoot>`), no credentials. SDK `forkSession` is same-store only, so: fork inside the source store, then move the new file into the destination store under the same project folder name. The original is never touched. |
| Extra folder not tied to an account                 | Discovery yes; import only via the rows above | The copy must land in a real account's store.                                                                                                                                                                                                                                                                                                          |

Open risk for Claude, to settle before building: whether a transcript created under account A
resumes under account B (signed thinking blocks and organisation-bound metadata may be rejected),
and whether sidecar directories next to the transcript (subagents, tool output) must move too.

**Live test result (2026-11-30, Claude CLI 2.1.332, two real logins, same organisation, different
users):** passed. A throwaway conversation created under account A was forked inside A's store with
the SDK, the copy's `.jsonl` was moved to the same project folder name in B's store, and
`claude -p --resume <copy id>` under B answered correctly from the copied history, keeping the copy's
id. Repeated with a conversation containing a tool call and its result: passed. No sidecar
directory had to move. Not covered: transcripts with thinking blocks (none were produced), accounts
in different organisations, and the same flow driven through Synara instead of the CLI.

**Second live test, same day:** a source conversation with two signed thinking blocks plus a tool
call was forked, moved and resumed under the other account with thinking enabled: passed, and the
resumed turn added its own thinking block. Still not covered: different organisations, and the flow
driven through Synara. The user then approved building step 2 (Claude any account; Codex only
between accounts on the same base home) and removing the welcome-step import button. Step 3 (extra
folders) is not approved yet.

Build order, each step gated on the previous:

1. **Live test** (isolated instance, two real Claude logins): fork in store A, move the copy to
   store B, resume one turn under B. Report the result to the user before continuing.
2. If it passes: `destinationProviderInstanceId` on `ImportProjectInput`, restricted to the same
   driver and to the feasible cases above; the dialog shows "Continua con" only where a choice
   exists (tavola B shows the control). Otherwise keep "the copy stays in its account" and state it.
3. Extra folders: offer **"Add as account"** (creates a provider instance with that `homePath`,
   reusing instance settings) instead of a new kind of source. No new store, no migration.

STOP if any step needs to copy or rewrite credentials, resume the original session, or edit a
transcript's content beyond what the date restore already does.

### Phase 7 — Docs and close-out

- Rewrite `docs/project-import.md` and `apps/marketing/content/docs/features/project-import.mdx`
  to the new flow; drop the "single-conversation Import thread remains available separately" line.
- `CHANGELOG.md` entry. No What's New text unless asked.

## 7. Constraints and STOP conditions

- Contracts stay in `packages/contracts`; shared pure logic in `packages/shared` with explicit
  subpath exports. Provider-specific reading stays in `apps/server/src/provider/*`.
- Never mutate `process.env` to read another Claude account; keep using the child-process helpers.
- Never resume, append to, move or delete an original conversation or its transcript files.
- Imported threads start `approval-required` and never above a managed runtime-mode ceiling.
- Session files, titles and paths are untrusted data: render as text, never execute or follow them.
- No migration is needed for Phases 1–5. If one becomes necessary it must be additive and gets an
  independent data-preservation review (`bun run migrations:check`).
- Ships in Stable and Beta alike; no cross-channel reads (`~/.synara` vs `~/.synara-beta`).
- STOP and report instead of improvising when: a change would make an import non-idempotent, the
  origin ledger would need rewriting, a fix requires touching transcript follow/scroll code, or the
  UI needs to differ from the chosen Paper variant.

## 8. Verification

While iterating: the affected Vitest files only (`bun run test <path>`; never `bun test`).
Before reporting done: `bun run fmt:check`, `bun run lint`, `bun run typecheck`, the server
project-import and import-thread suites, the web `projectImport`, palette and onboarding suites.
`bun run windows-runtime:check` because Phase 1 touches child-process helpers' callers.
Live check with `/verify` in an isolated instance against the Phase 0 fixtures, with real Claude
and Codex stores read-only: the six scenarios in Phase 1 acceptance, a 60-project scroll, a batch
with Stop and Retry, and the onboarding step on a fresh home. Report what was not verified
(Windows packaged behaviour, real multi-login accounts) plainly.

## 9. Decisions (user, 2026-11-30)

1. Dialog variant: **A**, with the recommended projects preselected.
2. Phase 6: investigation first. Done (see Phase 6); the Claude live test is the next gate.
3. Recommended-selection rule: **active in the last 30 days with at least one conversation not yet
   imported.**

Still open: nothing blocks Phases 0–5. Phase 6 step 2 waits for the live-test result.
