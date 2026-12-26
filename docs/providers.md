# Providers

Synara does not host models or sell a separate model subscription. It operates supported
coding-agent runtimes installed and authenticated on your machine, then presents them through one
consistent workspace.

## Background compaction

Turn on **Settings → Chats → Conversation → Background compaction** to reduce
the pause when a long chat fills its context window. It's off by default because
preparing a summary costs tokens even if you never use it. Existing chats pick
up changes when they can resume safely, after tasks and approvals finish.

- **Codex 0.169.0+** handles timing and summaries itself. Synara passes
  `features.async_compaction=true` unless the account or active profile already
  sets it. This leaves `config.toml` unchanged.
- **Claude Code** runs `/compact` on a copy between turns, using the same account
  and model with tools, hooks and MCP servers disabled. Auto-compact must be on.
  If you send a message before the summary is ready, the chat continues on the
  original session. Synara also skips the copy if either transcript changes.

Claude uses the CLI's auto-compact threshold, which can be lower than the model's
context window.
Synara excludes the previous summary when measuring the available space. It
starts at 95% full, or as early as 65% if another turn like the last one would
hit the threshold. A long sequence of tool calls can still fill the window
within a single turn and pause for native compaction.

## Turn inactivity

Settings → Providers → Performance → Turn inactivity timeout applies to new turns. Provider default keeps each host override and provider default (10 minutes for Antigravity, Cursor, Droid, Grok and Omp, 15 for Codex, 30 for Devin). Off disables the ordinary silent-turn watchdog. Activity resets the timer and pending human decisions pause it. Separate transport, tool, background and process recovery policies continue to apply.

The host override is a per-provider server environment variable:
`SYNARA_ANTIGRAVITY_TURN_IDLE_TIMEOUT_MS`, `SYNARA_CODEX_TURN_IDLE_TIMEOUT_MS`,
`SYNARA_CURSOR_TURN_IDLE_TIMEOUT_MS`, `SYNARA_DEVIN_TURN_IDLE_TIMEOUT_MS`,
`SYNARA_DROID_TURN_IDLE_TIMEOUT_MS`, `SYNARA_GROK_TURN_IDLE_TIMEOUT_MS` and
`SYNARA_OMP_TURN_IDLE_TIMEOUT_MS`. Each takes a positive number of milliseconds
and replaces the built-in provider default; an unset, empty, non-numeric or
non-positive value keeps that default, so `0` does not disable the watchdog. A
timeout selected in Settings replaces the host override, while Provider default
keeps it.

## Supported providers

| Provider                                                                | What Synara connects to                                        |
| ----------------------------------------------------------------------- | -------------------------------------------------------------- |
| [Claude Code](https://www.trysynara.com/docs/providers/claude-code)     | Your installed Claude Code runtime and authenticated account   |
| [Codex](https://www.trysynara.com/docs/providers/codex)                 | Your installed and authenticated Codex CLI                     |
| [OpenCode](https://www.trysynara.com/docs/providers/opencode)           | Your local OpenCode runtime and configured model providers     |
| [Cursor](https://www.trysynara.com/docs/providers/cursor)               | Your local Cursor agent runtime and account                    |
| [Devin](https://docs.devin.ai)                                          | Your installed and authenticated Devin CLI                     |
| [Antigravity](https://www.trysynara.com/docs/providers/antigravity)     | Your installed and authenticated Antigravity CLI               |
| [Grok Build](https://www.trysynara.com/docs/providers/grok)             | Your configured Grok Build runtime and access                  |
| [Pi](https://www.trysynara.com/docs/providers/pi)                       | Pi and the model providers configured through it               |
| [Oh My Pi](https://www.trysynara.com/docs/providers/omp)                | Your installed Oh My Pi runtime and configured model providers |
| [Factory Droid](https://www.trysynara.com/docs/providers/factory-droid) | Your installed and authenticated Droid runtime                 |

Provider availability can differ between the current stable release and development builds. Use the
provider settings in your installed Synara version as the authoritative list for that build.

Provider settings report a provider as connected when an enabled account is ready.
A ready secondary account keeps the provider available when its default account is
disabled. Implicit new-chat selection prefers a usable configured account from the
selected provider. Explicit account picks and live sessions keep their exact account.

For Codex, the model picker's Speed menu offers Ultrafast when the selected account's
Codex CLI catalog advertises it for that model. Availability depends on the account
and its workspace permissions. [Codex speed modes](https://learn.chatgpt.com/docs/agent-configuration/speed#ultrafast-mode)

When workspace-managed configuration prevents isolated Codex title generation,
Synara derives the automatic chat title locally from the task in the first
message. That fallback uses no extra model request.

Agents can rename a chat with `synara_set_thread_title`, for example when you ask
for a new title after the conversation's goal changes. Without `threadId` it renames
the agent's own chat; renaming a chat on another computer still needs `threadId`.
Automatic titling does not overwrite a title set this way.

Codex text generation (chat titles, recaps, composer predictions, branch names,
commit messages and PR text) runs `codex exec` with every tool switched off, both
through `--config` and in a private `config.toml`. Synara writes that file after
reading the CLI version and leaves out switches the installed CLI cannot load:
`agents.enabled` is set only on Codex 0.145 and newer, because older CLIs read every
`[agents]` entry as an agent role and refuse the whole config. Codex 0.177 refuses unknown
`--config` keys, so Synara sends only keys the CLI accepts. When a newer CLI refuses
one, Synara drops that key from the command line, keeps it in `config.toml`, and
retries. After a Codex CLI update, run the live check to confirm the model still gets
no tools: `SYNARA_LIVE_CODEX_TEXT_GENERATION=1 bunx vitest run src/git/Layers/CodexTextGeneration.live.test.ts`
from `apps/server`.

A build that encounters a newer server settings format preserves the file and
provider credentials. Open the same app channel on a build that supports the
saved format.

When importing legacy browser settings, Synara keeps any configured server provider,
including its endpoint and vault password. It imports missing provider instances and
records which provider kinds and instance IDs it handled. A retry cannot recreate an
instance deleted after import. The browser keeps its existing local credentials until
the server acknowledges the import. Older builds can discard this receipt metadata
when rewriting the settings file, so replay protection depends on a supporting build.

## Idle provider sessions

The server checks for stale provider sessions every five minutes. Set
`SYNARA_PROVIDER_SESSION_REAPER_MS` in the server environment to change how long
a session must be inactive before the sweep can stop it. Use a non-negative
whole number of milliseconds. Unset or invalid values use the 30-minute default.
Set it to `0` to disable the sweep.

The separate runtime idle timer still uses `SYNARA_PROVIDER_RUNTIME_IDLE_STOP_MS`
and defaults to 5 minutes. To turn off both idle cleanup mechanisms, set both
environment variables to `0` before starting the server. Idle provider processes
can then continue to hold memory until they stop for another reason.

At most two idle provider processes stay warm (`SYNARA_MAX_IDLE_PROVIDER_RUNTIMES`);
the oldest idle one stops when another becomes idle. A process that has just
started and has not run a turn yet is exempt for 30 seconds, so a batch of new
threads is not restarted while each waits for its first turn. When that grace
ends, the limit applies again.

## Crash recovery

Crash recovery distinguishes previous-process turns from work started by pending
command replay during this boot. Capture and restart cleanup use the same
provider admission lease as turn startup and check the actual native session
owner. Pending Stop commands still replay before recovery decisions. A later
turn, including one that has already failed or been interrupted, invalidates an
older automatic continuation; it must not be submitted again by that record.

On Windows, the provider process snapshot compares UTC creation times when
tracing descendants. A process older than its recorded parent belongs to a
previous use of that parent PID. Equal or missing timestamps keep the process
in the tree. Exit checks still inspect previously captured processes by identity
even if their parent PID has since been reused.

At graceful shutdown, provider exit events have a bounded one-second drain
window to reach the durable journal before the event consumer closes. Only the
matching root session/provider/lifecycle exit satisfies that drain; a child-task
exit or an early persisted stop intent does not prove clean completion. When
the journal keeps rejecting writes during shutdown, runtime consumers end their
retries after the grace period so provider teardown can finish. On restart,
Synara replays journaled events and reconciles interrupted turns. This does not prove
native process cleanup on every platform or survive an immediate process kill.
The desktop app also bounds its native-input and local-service shutdown stages
so a stalled helper can release the desktop instance lock. The backend retains
its own graceful shutdown and process-exit checks.
Opted-in desktop installations report fixed recovery failure categories through
the [anonymous reliability lane](diagnostics.md#anonymous-reliability-reports).

## Usage-limit recovery

**Settings → Providers → Resume after usage limits** enables automatic continuation and defaults to off. Codex and Claude can supply provider-classified terminal quota refusal and a future reset deadline. Synara waits for every blocking window it can verify; missing, stale, unrelated-account or ambiguous reset information leaves recovery manual. Usage panels and percentage warnings alone never schedule work. Other adapters remain manual until they expose equivalent terminal evidence. Native provider retries keep ownership of their active turn. Claude automatic recovery requires a verified native OAuth account profile on macOS or Linux. Windows policy scope, environment-token/API-key/helper authentication, federation profiles, and unreadable or unsupported native settings remain manual. Codex requires its native account ID; rotating tokens alone never establish durable identity.

Recovery runs on the execution host, persists across its restart, and sends a guarded continuation rather than replaying the failed prompt or an in-flight tool call. It keeps the selected provider account and model. Account/route changes invalidate the saved binding; unreadable identities remain manual. A timed-out recheck of an already verified account retains its wait for another attempt; a confirmed missing or changed identity cancels it. An identity that was never verified is not adopted later. Stop and disabling the preference cancel pending waits, including a Stop that arrives before the terminal refusal. A repeated refusal with the same or an earlier reset cannot create a tight retry loop. The original failed turn stays failed, and uncertain provider delivery remains blocked for reconciliation.

For Synara Remote, deploy the updated account API before rolling out updated execution hosts or iOS clients. Host execution can resume while the phone is closed. Live Activity registrations expire after 4 hours and completion notification watches after 24 hours; push updates are not guaranteed after those registrations expire. Registration expiry does not stop host execution.

## What Synara manages

Synara provides the shared operating surface around each provider:

- Project and task ownership
- Provider and model selection
- Conversation and tool activity
- Approvals and user-input requests
- Terminal, browser, file, and diff surfaces
- Git environments and checkpoints
- Session continuation where supported
- Provider handoffs
- Usage information where the provider exposes it

Commands remain ordered within a task, while independent tasks use separate delivery lanes
with bounded concurrency. A command receipt confirms durable acceptance; provider execution
continues in the background. After restart, Synara resumes from the settled event prefix and
the delivery journal, preserving completed deliveries and requiring reconciliation for ambiguous
provider calls. A task waiting on a slow provider operation does not hold another task's lane.
Recovery also isolates persisted child commands whose owning task is missing or deleted. It
does not create a replacement provider session or resend those commands. Undispatched work is
blocked, ambiguous delivery results keep their uncertainty, and a surviving child is marked
with an error while unrelated tasks remain usable. Persisted Claude compaction reviews with an
unavailable owner remain held for reconciliation; startup skips their provider recovery instead
of failing or resending the held message.

If a chat loses a send acknowledgment, Synara keeps the original command identity
and checks the conversation or the server's command receipt before another attempt.
An accepted send consumes the matching queued item or unchanged recovered draft.
An unresolved send keeps its attachments and promoted chat; a confirmed rejection
allows a fresh attempt. Queue acceptance is persisted before removing the item,
so a stale queue snapshot cannot resend an already acknowledged item.

Desktop and HTTPS browsers also use a shared browser lock between windows. Plain
HTTP LAN clients retain same-window coordination, but simultaneous first sends
from separate tabs do not have that atomic guarantee. An interrupted queued claim
on HTTP can remain pending until its accepted message appears or a secure client
can reconcile it. Manual recovery records survive a reload in the same window;
they do not reconstruct every editable attachment/context after the window closes
before the live draft rollback finishes.

An uncertain delivery remains blocked after a server restart. **Unblock thread** reconciles
that delivery; it does not stop a provider process that is still running. For a stalled Claude
turn, use **Stop** first and wait for session retirement, then abandon the uncertain delivery
with **Unblock thread** before explicitly sending a new message. An ambiguous Claude send
on a root thread stays blocked while this server owns a live or unverified runtime. Stop's dispatch acknowledgement
alone does not prove that cleanup finished. A missing native interrupt acknowledgement is not
reported as a failed explicit root Claude Stop when that same command's receipt confirms retirement
of the observed runtime generation. Failed or unverified cleanup remains an error.
If a failed local startup leaves the session idle,
or a locally owned query remains ready without an active turn, an explicit user Stop can retire
that known generation before Unblock. The idle Stop refuses a newer turn or replacement runtime.
Ordinary idle Stops without an uncertain root Claude send remain no-ops. After a server restart, Unblock may reconcile an
untouched inherited delivery once the new server confirms it owns no live, retained or background
work for that task. This restores delivery; it does not prove that every process from an older
server exited or that its external effects were cancelled. Synara does not automatically resend
the original ambiguous message. This guard applies to ambiguous root Claude sends; child
threads retain their existing manual-abandon behavior without stopping the parent. Child
recovery is not covered by the root-runtime retirement proof.

When an interrupted send's claim expires and no active runtime or projected turn owns it,
Synara can clear the block without replaying the message. The provider may have accepted
the original send. Check the conversation before resending.

If Claude Code settings disable **Full access**, Claude can refuse the permission
change before a message enters its queue. Switch to **Ask for approval** and resend
the message. This refusal leaves the thread available. On restart, Synara also
clears older blocks on idle threads when the recorded failure shows that this
refusal alone prevented a turn from starting. Synara never resends the original
message or skipped follow-ups during recovery.

A Claude steer can wait for permission-mode control or attachment preparation before entering
the native prompt queue. If its original turn ends or the runtime is replaced during that wait,
Synara rejects the unsent steer and preserves the newer session state. The final ownership check
and queue admission run synchronously, so cooperative yielding cannot admit the old steer to a
newer turn. Queued follow-ups retain their normal turn boundary and wait for any replacement turn
to settle.

Codex native resume is confirmed only when the runtime returns the requested thread ID.
If a recoverable resume failure starts a fresh Codex thread instead, Synara treats its native
history as unavailable and carries the stored transcript through the existing bounded recovery
summary. Starting the replacement process alone does not prove that native history was restored.
Recovery remains pending until Codex acknowledges the recap turn, or another provider reports
matching terminal success. Synara then retires the durable recovery marker; rejected
submissions keep it for retry, and an explicit stop discards it.
This applies to every provider after a stored provider change. Delayed recovery
evidence can retire only the provider session generation that accepted the recap,
so an old activity retry cannot discard a newer session's pending transcript.
If the runtime restarts before that evidence is committed, Synara conservatively
retains the recap for the next accepted turn, even when native resume succeeds.

Native code reviews accept their review target, not prompt attachments. A review request with
attachments is rejected before the message or attachment claim is accepted. Send those files as
an ordinary message instead; no extra provider send is made automatically. An unsupported review
already accepted by an older host fails before provider startup if it has not been delivered yet;
its saved message and files remain available, and later ordinary messages are not blocked.

Codex's internal `turn/moderationMetadata` notifications stay in local native event logs
when logging is enabled and do not create conversation activity rows. Actual provider
errors still appear. Previously stored activity rows are preserved.

Codex `guardianWarning` and `warning` notifications appear as runtime warning notices.
Their messages are retained in local thread activities, up to the existing 2,000-character
warning limit, so they remain available after raw runtime events age out. These warnings
remain visible when the provider supplies no turn ID. Routine approved Guardian reviews stay
quiet, and credential values in warning messages and details are redacted before storage.
These warnings do not fail the session or create operational diagnostic incidents.

Runtime events are journaled before live subscribers receive them. All built-in adapters can combine
contiguous assistant-text deltas into one durable event. The first batch uses only text already
available from the adapter. Later batches can wait up to 40 ms for more text. Each batch
is limited to 32 KiB of UTF-8 text and 256 source events. A different thread, turn, item, stream kind, or
metadata ends the batch. Tools, reasoning, terminal events and errors flush preceding text
immediately. Native interruption and session teardown begin before waiting for text persistence.
Session teardown and the text drain run concurrently under the old lifecycle generation;
retirement waits for both, and a teardown failure preserves that generation and the accepted text.
Stop, session replacement and graceful shutdown flush before retiring the text's owner.
Conditional Stop records its command identity, original runtime generation and exact provider turn
before sending physical control. A database retry can finish that same retirement, but cannot adopt
a replacement runtime or a later turn in the same runtime. The receipt uses the existing internal
runtime payload; it adds no transport field or database migration. Failed observations remain
retryable or explicitly uncertain rather than being acknowledged as a successful Stop.
If the initial target cannot be saved, Stop is rejected before any adapter call; a new explicit
Stop may observe the current target. Interrupt-only controls for steer and goal fences preserve
queued messages and transcript bootstrap when finishing the same receipt after a retry.
ACP, OpenCode and Pi omit the duplicate native payload for mapped, turn-scoped assistant
text after native logging. The source tags and canonical routing fields remain intact.
Unknown canonical metadata and any raw payload still present at the pump prevent batching.

Batching requires the adapter's explicit `fresh-ids-once` guarantee. Each canonical event
gets a fresh local ID. Neither the live ACP subscriptions nor the other adapters’ queues
redeliver consumed IDs after reconnection. Adapters without this guarantee keep every event.
A batch retains its first canonical ID and timestamp, and retries exactly the same content
after an uncertain commit. Recovery reads the accepted journal rows with the existing ordered
consumer cursor; a batch is never published before acceptance. Abrupt process death can lose
text still inside the admission window, as it can lose other events not yet accepted.

Conversation rollbacks and checkpoint reverts record removed turn IDs in the thread history.
Queued or replayed assistant text and completions for those turns cannot recreate a reply.
The journal cursor still advances, and recovery drops the removed turns from open-turn replay.
Late output for retained turns continues to follow the normal finalization rules. Older history
without recorded turn IDs and output without a turn ID cannot be matched by this check.

Checkpoint capture and undo remain ordered for tasks sharing the same physical workspace.
Slow Git work in one workspace leaves other workspaces free to progress. Recovery preserves
completed captures and undo outcomes; an interrupted operation with an uncertain outcome
is reported for inspection instead of automatically changing the workspace again.

Pi preserves separate assistant messages within a turn, including progress before tool calls
and the final response. Reasoning items also end with their SDK message. Retries start new
message items while the overall turn remains active until Pi settles. This applies to newly
received messages; previously stored concatenated replies are not rewritten.

Devin ACP subagents and background shells use the existing task and subagent controls. Their
activity stays with the launching turn and child thread, including nested work that continues
after the parent response ends. Synara distinguishes assistant text by subagent even when
multiple agents supply the same message ID. Later chunks from the same subagent with that
ID keep their original message within the running session. Reasoning chunks with a message
ID follow the same ownership rules. Whitespace alone can continue the current message
without starting a new segment for another agent.
Stopping a subagent also covers descendants reported while Devin processes the cancellation.
While cancellation is pending, Synara declines new permission requests and questions
from that branch. The parent and sibling tasks keep running. If cancellation fails,
subsequent requests from the still-running branch follow the original approval policy.
Questions with an explicit but invalid subagent ID are declined before reaching the parent.
When replay restores a running shell or subagent, a late replay event can still report
its final outcome, even if the user stopped the task after it reappeared. Repeated
completions do not create duplicate task events.
A local stop remains subject to a later native completion; after restart, session replay can
restore the original ownership and correct the recorded outcome. If native resume fails, Synara
reports that the old task can no longer be tracked or controlled rather than claiming it completed.

Claude's readable reasoning appears as compact progress text between tool actions while it works.
Open a reasoning row to read its available detail. This text comes from the running provider;
Synara does not make another model request to generate it. Models that do not return readable
reasoning continue to show their normal tool activity and assistant messages.
Claude's tool-use summaries also appear as expandable text between tool groups. API retries
show their attempt count and reported delay. Authentication displays its latest state, including
between turns, with a Settings hint when attention is required; raw login output is not shown.
These rows use events already supplied by the provider and do not trigger extra model requests.
Claude's published-change notifications refresh the task's Git and pull-request metadata through
its existing repository lookup. They are system notifications, not additional tool calls or runtime
warnings; the notification's URL and branch are unverified hints and do not replace that lookup.

The Environment panel's Usage section shows enabled accounts for the active provider, with a
separate row and detail menu for each account. Providers with multiple accounts show account names
beside the provider label. Settings → Usage uses the same account-specific snapshots.
In Settings → Usage → Sidebar, select up to four enabled accounts for the rail rings, including
two accounts of the same provider (for example, personal and work Claude accounts). Each ring's
hover card identifies the account and shows its own usage. The rings use the same account color
dots as the model picker. Existing provider selections keep
their default accounts selected. Temporarily disabled accounts keep their saved selection;
only the first four available selected accounts appear in the rail.
Usage checks follow each account's configured credentials; unassigned thread telemetry and
provider-wide local totals are not used as a fallback for an individual account.

### How usage is read

Usage checks reuse the login each provider's CLI already stores on this computer. Tokens are
sent only to that provider's own servers. Some of these endpoints are internal to the provider:
they are undocumented, can change without notice, and the provider's terms may not cover
third-party use.

| Provider | Credential Synara reads                                                                      | Requests Synara makes                                                                                                                                                                                        | Token refresh                                                                                                                                                                                                                                                         |
| -------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex    | `auth.json` or the macOS keychain, only to check that a login exists and which account it is | None. The installed Codex CLI answers through `codex app-server` (`account/read`, `account/rateLimits/read`).                                                                                                | Left to the Codex CLI. Synara never sends, refreshes or rewrites Codex tokens.                                                                                                                                                                                        |
| Claude   | The Claude Code OAuth token in `.credentials.json` or the macOS keychain, read-only          | `GET https://api.anthropic.com/api/oauth/usage`, the internal endpoint Claude Code uses for its own usage display. The request identifies itself as Claude Code (`User-Agent: claude-code/…`).               | Left to Claude sessions. Synara never redeems Claude refresh tokens; when the stored token is expired or rejected, it asks a short Claude session for usage instead.                                                                                                  |
| Grok     | The SuperGrok session in `$GROK_HOME/auth.json` (default `~/.grok/auth.json`)                | `https://cli-chat-proxy.grok.com/v1/billing` and `/v1/settings`, the Grok CLI's billing API, with the Grok CLI's `x-xai-token-auth` header. An xAI API key is checked against `https://api.x.ai/v1/api-key`. | **Synara refreshes the session itself.** When the access token is within five minutes of expiry, Synara redeems the stored refresh token at `https://auth.x.ai/oauth2/token` and writes the rotated tokens back to the same `auth.json`, preserving its other fields. |

Unlike Codex and Claude, Grok session renewal is not delegated to its CLI. Refreshes run under a
per-file lock and re-read `auth.json` first. If another process already rotated the token,
Synara uses that rotation instead of redeeming a stale one.

## Keep Synara responsive

Settings → Agent providers → **Keep Synara responsive** is enabled by default.
Synara gives newly launched local agent processes a moderate CPU scheduling priority:
nice +5 on macOS/Linux and Below Normal on Windows. Their children normally inherit it,
including tests, compilers, and browsers. Processes that explicitly change their own priority
can override that inheritance. This does not use background I/O or network throttling.
Resolved native macOS/Linux executables and WSL workspaces adjust nice before executing the agent, so its initial threads
and immediate children inherit the lower priority. Native launches preserve an already lower
inherited priority. Windows applies Below Normal immediately after spawn; a launcher or `.cmd`
shim that creates a child before that call can race the adjustment. The Effect runtime applies
it when its spawner returns, after spawn-event and stream setup; that window remains a Windows
limitation. Changing only the Windows launcher would not change WSL guest scheduling.

The setting is read at process launch; already running agents and their children are not
reprioritized. Restart existing sessions after changing it to apply consistently. Providers
that launch a process per turn pick it up on the next launch. Pi's SDK runs inside the server,
so its supervised shell commands receive the priority selected when that session started.
An externally managed OpenCode server must be configured by its operator.

The Synara server, terminals opened by the user, Git checkpoint helpers, and brief version,
authentication, and dedicated Codex/Claude model-list probes keep their existing priority.
ACP/OpenCode discovery uses the shared agent process/server and retains its agent priority.
Auxiliary Codex/Claude model-generation processes use the agent priority. Priority changes are best effort: an OS
failure is logged and the agent launch continues. Lower CPU priority improves scheduling
under contention; it does not impose a CPU quota or guarantee response times under overload.
Unresolved native executables launch directly to preserve startup errors such as ENOENT;
if that direct launch succeeds, priority is adjusted after spawn as a best-effort fallback.
If the native system `/bin/sh` is unavailable, Synara logs a warning and uses the same
direct-spawn fallback. These fallback paths can race initial threads/children; actual shell-less
Linux images and WSL guests without `/bin/sh` have not been verified.

## What remains provider-owned

The provider still controls:

- Installation
- Authentication
- Account and subscription limits
- Model availability
- Tool behavior
- Permission semantics
- Service availability
- Provider-specific session features

A provider working in its own terminal is an important prerequisite, but not a guarantee that every
provider feature is supported through Synara.

## Connect a provider

1. **Install the official runtime.** Use the provider's official installation instructions.
2. **Open Settings → Providers.** Confirm that the provider is detected and enabled, then select
   its account and choose **Sign in**. Synara starts the provider's authentication flow in the
   account environment. Complete any browser, Apple, enterprise, device-code, or credential prompts.
3. **Check authentication.** Synara rechecks provider status when the login process exits; for
   interactive CLIs, choose **Check authentication** after completing the prompts. A successful
   process exit alone does not establish authentication. A custom executable path is only needed
   when the installation cannot be discovered automatically.
4. **Check model discovery.** Open the model picker and confirm that the expected models and options
   appear. Synara discovers many provider capabilities at runtime; the result can depend on the
   installed CLI version, account, subscription, and provider configuration.
5. **Start a small test task.** Use a harmless objective in a test repository before relying on a
   newly configured provider for important work.

### Devin CLI

On the machine running Synara, check the installed CLI with `devin --version` and the default
CLI account with `devin auth status`. If the CLI is signed out, run `devin auth login`. For a
separate Synara account profile, use **Sign in** on that profile so Devin saves the login in
the selected account environment.

Synara runs `devin doctor --json --process-model in-process` inside its Devin health check
with the selected profile's credentials and endpoint. A failing environment check marks the
provider as needing attention with the doctor's detail. Warnings appear on the provider's
account row in Settings. Run `devin doctor` in a terminal for the full report.
Model, skill, and slash-command discovery use the same profile environment as the session.

If a turn stalls, run `devin update`, then start a new Devin thread in Synara to launch the
updated executable. Cognition's 3000.14.30821 stable release shortened stalled model stream
retries from four minutes to 40 seconds. See the [Devin CLI changelog](https://docs.devin.ai/cli/changelog/stable).

Synara passes its thread-scoped orchestration tools and granted connectors through ACP when
creating or reopening a Devin session. Devin keeps using its own login, skills, and MCP settings.
The skills picker shares a short-lived inventory per provider profile and workspace. Discovery
runs in-process, so opening the picker does not start a Devin daemon.
Model discovery runs independently of slash-command discovery, so a slow command handshake
does not delay the model catalog.
For an open thread, Synara can reuse the command list advertised by its running Devin session
when the account, workspace, executable, and environment match.
A fresh discovery waits for the ACP command announcement with a bounded deadline.
Call `synara_capabilities` from a Devin thread to inspect the available Orchestrator v2 targets
and runtime modes. A coordinator can pre-approve recognized Synara MCP tools for one call.
**Approval required** keeps command approval for tracked shell calls when Devin omits the
type from its ACP permission request. The **auto** runtime mode maps onto Devin's native
smart mode: operations the CLI considers safe proceed without prompting, and the remaining
permission requests still surface as Synara approvals. In **Approval required** threads,
a provider instance can instead pin its permission posture (`accept-edits` or `smart`)
in its instance configuration.

Plan mode in Devin threads produces proposed plans Synara renders natively. During a
plan-mode turn, Devin's harness maintains the plan in a per-session `plan-*.md` file,
by default under `~/.devin/plans`. Synara reads that specific path from the session's
`cognition.ai/planFilePath` metadata. At turn completion, Synara keeps the turn active
while it reads up to 512 KiB from the file, with a one-second time limit.
If the file is missing, unchanged, or too slow, Synara checks the assistant reply for
`<proposed_plan>` tags. After an ACP response or a user interruption, the next turn
can start once the completion event is queued for delivery. If the ACP prompt fails or
times out from inactivity, Synara retires the transport when it queues the failure.
The next turn can recover from the saved session cursor. Model changes, including
Fusion pairings, apply live inside the running session.
If `/compact` times out, Synara reports a failed compaction and closes the local
transport. The next turn can reopen the session from its saved cursor.
Steering sends the message into the active turn when the installed CLI advertises mid-turn
prompt support.
Synara automatically continues an unresponsive turn only after its cancellation is
queued for delivery. This restart keeps the provider instance, launch agent type, and
last applied model selection.

Provider instances can also select the execution target (local or `--cloud`), the process
model (`in-process` or `daemon`), and a specialized agent type (`review`, `codemap`, or
`summarizer`) at spawn time. New and resumed sessions use the adapter's execution
target and process model unless the session overrides them. Switching to Cloud drops
the inherited local process model. Cloud execution ignores the agent type and the spawn-time
model flag. Synara skips local model discovery on cloud startup, resolves the requested
model against the live cloud session when sending a turn, and rejects cloud sessions that set
a specialized agent type, an explicit local process model, or the local sandbox. The
empirical protocol surface these behaviors build on is recorded in
[devin-acp-capabilities.md](devin-acp-capabilities.md).

On Windows, Synara prepares process tracking before launching Devin so Stop can verify that the
CLI and its child processes have exited before Synara starts a replacement runtime.

## Enable or disable providers

In **Settings → Providers → Enabled providers**, turn a provider off to hide it
from provider and model pickers, ordering, CLI tools, custom model settings, usage
options, and the plugin library. Its accounts, saved configuration, custom models,
starred models, and existing threads are preserved; running turns are not interrupted.

Expand **Disabled providers** in the same section to turn it back on. Its saved
preferences return, including its position and whether it was hidden from the
provider picker. Enabling a provider does not install its CLI or sign it in.

## Models and effort options

Providers expose different selection models:

- A fixed catalog
- A catalog discovered from the installed runtime
- User-configured custom models
- Reasoning, effort, mode, or variant options
- Account-dependent availability

Synara normalizes these choices into the composer where possible without pretending that every
provider has identical capabilities.

Antigravity uses the active ACP session's model catalog when available. Its model picker keeps
planner IDs distinct and shows the thinking levels each model advertises. Older runtimes use
the CLI catalog. A saved planner that the session no longer offers requires a new selection.

OMP's internal sub-agent roles are not user-selectable models. Synara discovers the runtime's
model catalog without reading `modelRoles` from repository configuration. A stale saved `role:`
selection that the runtime does not advertise requires an explicit model choice; Synara does
not silently substitute another model or account. Concrete model selections saved by the old
role picker retain their model, account and thinking options, including custom selectors.

Claude Code may discover a model under an alias while reporting its concrete model ID separately.
For a release newer than Synara's catalog, the picker shows the concrete ID. Agent Gateway accepts
that ID when it resolves to one discovered non-default model; ambiguous IDs require an exact
advertised alias. A target that names a non-default alias is stored under the concrete ID
discovery reported for it, so later turns keep the model the first turn ran on.

Claude effort levels, adaptive-thinking support and fast-mode availability come from the installed
CLI when it supplies that metadata, including for models newer than Synara’s fallback catalog.
When effort is unset, Claude Code keeps its own default; Synara offers only the native effort
levels and validates explicit selections against the session’s catalog. Older CLIs retain fallback behavior for metadata
fields they omit.

A thread or draft can store a bare Claude alias (`fable`, `opus`, `sonnet`, `haiku`). The composer
resolves it to the model Claude Code reports for that alias in discovery (`resolvedModel`), so the
model picker names and sends the model that runs, including a release newer than Synara's catalog.
Before discovery answers, and on other surfaces such as hover cards, the alias reads through
Synara's alias table, which follows the CLI's aliases at release time: `fable` is Fable 5.2,
`opus` is Opus 5.6, `sonnet` is Sonnet 5.6 and `haiku` is Haiku 5.5.

Synara also reads a small remote model catalog, [`catalog/models.json`](../catalog/models.json) on
`main`, so a new Claude release becomes selectable before an app release or a CLI update lists it.
The server downloads it at startup and every six hours, keeps the last valid copy in its state
directory and falls back to it offline. The catalog can only add Claude model IDs and names; it
cannot remove models, move aliases, change the default or set capabilities, which come from the
newest known model of the same family. A model the runtime already reports keeps its discovered
entry. Auto permission mode still requires the model in Claude Code's own discovery. **Refresh
models** in Settings → Claude re-runs discovery for every enabled Claude account and re-downloads
the catalog, so a newly rolled-out model shows up without signing out and back in.

Claude model discovery caches catalogs by the detected CLI version as well as the executable
path. A detected CLI update refreshes the picker even when the path stays the same, including
after a restart. Catalog revalidation uses a temporary Claude process because running sessions
retain the model metadata returned when they initialized. Ordinary picker reads share the
server cache rather than starting a process each time.

Codex plugin catalogs run in a dedicated discovery process scoped to the same working directory,
account, home, configuration, and authentication generation as the request. Discovery stdout
frames have a 32 MiB limit because `plugin/list` is not paginated and catalogs can exceed 16 MiB.
A response beyond that bound fails discovery without stopping a conversation. Conversation stdout
frames and all stdin frames retain the 16 MiB limit.

For Codex, successful model discovery determines the built-in choices, including when the returned
catalog is empty. Models absent from that catalog are not added back from Synara's static list.
Custom models remain available. Until discovery succeeds, Synara uses a static fallback; a failed
refresh keeps the last successful catalog. The shared discovery cache refreshes catalogs in the
background after its thirty-minute fresh window. Opening a provider/account tab in the composer
checks that catalog on demand and delivers any refreshed list directly to the picker. Other tabs
are not refreshed just because the picker opens, and there is no periodic timer for these checks.
Existing models remain visible while checks run silently, without a persistent refresh row.
If a check fails, an inline error offers **Retry**; a successful retry removes the entire row,
including when the catalog has not changed. The server shares concurrent requests, reuses successful
manual retries for at least one minute, and backs off failures. Checks for the viewed account take
priority over queued background catalog loads.
Failed refreshes retain the last successful catalog. Refreshing does not change the
selected model or restart running sessions, and availability still comes from the provider runtime.
Partial or fallback catalogs are retried on demand after a thirty-second cooldown and are never
persisted or substituted for the last complete catalog. The first upgrade to this cache format
discards the old catalog snapshot once, then rediscovers models on demand with the same shared
request and failure limits; accounts, saved models, and sessions are unaffected.

Accounts of one provider are told apart by who they are signed in as: a signed-in Claude or Codex
account reports its email (and, for Claude, its organization) in its Settings editor, in the
hover text of its picker tab and beside its name in the picker's account entries. The identity
comes from a fresh login probe on the execution host and is shown only to host owners. Cached
provider statuses and diagnostics exclude the identity.

The composer model picker has one tab per connected provider and a Starred tab. Starring a model
saves it together with its current effort, speed, and provider account, so one click (or
`mod+1`…`mod+9` while the picker is open) restores the whole combination, including the account.
Presets of a non-default account show the account name; presets of a removed or disabled account
are hidden. Model cycling prefers the active account's stars. A task that has started stays on its provider: only
that provider's tab and starred entries are offered. Supported provider executables can be pointed
at custom binary locations.

Starred models absent from the current catalog remain saved and can be removed, but cannot be
selected. They become selectable again when discovery or custom model settings add them to the
catalog.

## OpenCode V2

Synara selects the native `@opencode/client` API after a read-only `/api/info` probe;
`@opencode-ai/sdk/v2` remains the V1-server fallback (its package subpath is not the V2
server protocol). Managed and external servers use the same adapter boundary. V2 session
permissions, model/agent selection, prompt receipts, messages, execution events, forms,
MCP configuration, and pagination use their native contracts.

Scoped root dependency overrides keep Synara's Effect platform, SQLite, and test packages on
the catalog runtime. OpenCode's protocol/schema dependencies retain their own Effect version.

Install V2 following the [official guide](https://opencode.ai/v2/docs/), then select its
`opencode` executable in the existing provider account. Restart provider sessions and refresh
model discovery. V2 uses `@opencode/cli` or `anomalyco/tap/opencode-v2` for package updates;
V1 retains its own packages. External-server updates belong to that server's operator.

V2 discovery loads models before reading provider metadata, so Console providers initialized by
that first lookup appear on cold servers. When CLI help advertises `--standalone`, the model-list
fallback uses a private server with the selected account's environment instead of the background
service's shared port.

Preserve the OpenCode account/data directories to retain native session IDs. OpenCode owns
migration of its history and credentials. Synara does not copy provider databases or silently
replace missing resumed sessions. Existing supported V1 configuration remains readable by V2;
V1 plugins need migration. See [OpenCode's migration guide](https://opencode.ai/v2/docs/migrate-v1/).

The task-scoped Agent Gateway retains its existing credentials, capabilities, cancellation,
and ownership checks. V2 uses MCP PUT registration followed by status discovery. Computer
Use still requires a connected gateway on a managed server. V2 execution terminal events,
not individual assistant steps, settle turns; disconnect recovery checks native outcomes and
replays message snapshots before accepting a terminal event. Failed snapshot reads leave the
turn active for recovery to retry.
Rollback commits a cut at a user-turn boundary with provider file restoration disabled because
Synara owns workspace checkpoints.

## Resuming Claude conversations

When a saved Claude session ID has no transcript in the selected account's local store,
Synara starts a fresh native session and uses its retained thread history to supply context
for the pending prompt. The usual transcript bootstrap limits apply.

## Claude Monitor notifications

Claude Monitor can wake a session with output batches that the SDK does not forward.
Synara reads the bounded session-transcript tail to recover those notifications without
splitting the assistant reply. Each notification keeps its timestamp and task identity.
The transcript shows a compact Monitor update or terminal outcome; its output is available
in the shared detail disclosure. Failed and stopped outcomes stay explicit. Updates do not
mean the Monitor finished, and tool-only notifications do not enable assistant auto-follow.

## Provider sessions

Use [Import projects](project-import.md) to bring local Codex and Claude Code projects and
conversations into Synara. The flow links existing folders, merges matching project destinations,
and creates independent conversation copies without replacing your existing Synara work.

Each task owns a provider session.

Codex terminal notifications retain the turn they name. If a legacy completion
fallback has already allowed the next turn to start, a delayed completion, abort,
or terminal error for the previous turn updates its history without settling the
new turn or changing its gateway credential renewal state. A stale terminal also
removes only its old review membership so a later review-exit notification cannot
settle an unrelated new turn.

The session may preserve provider-specific behavior such as:

- Plans
- Tool calls
- Approvals
- Reasoning summaries
- Context usage
- Model changes
- Resume or reconnect behavior
- Provider-native subagents or workflows

Capabilities vary. Do not assume a control available for one provider exists for all of them.

Antigravity runs Google's official `agy acp` and uses the sign-in saved by the CLI.
Use **Approval required** to review native permission requests in the conversation.
**Full access** can grant a request once. Synara selects native Plan mode when offered
and preserves an independently selected native Plan. In Plan mode, file reads, searches,
supported Synara gateway reads and simple inspection commands like `pwd` and `ls -la`
can request one-time permission. Pre-authorized coordinators can perform supported
Synara reads directly. Edits and arbitrary shell commands remain blocked. An explicit
`exit_plan_mode` permission requires a decision before Synara leaves Plan mode.
Google documents personal Google sign-in for interactive, single-user development
with eligible Gemini models. For automated Gemini workflows, use a Gemini API key
or Gemini Enterprise. [Google ACP guidance](https://antigravity.google/docs/ide/extensions/acp/)

Additional AGY accounts use the CLI's file credential store in each account's private home.
Login, chat, model discovery and background usage checks use the same account directory.
The ordinary default account keeps the CLI's normal credential store. An account whose
credentials exist only in the OS keychain may need to sign in once inside its own profile.

Antigravity's step checklist (`update_steps`) shows as the turn's plan instead of tool rows; steps
it skipped or failed count as finished and say so. A command that exits with a non-zero code
shows as failed, although agy reports it as completed. Checks on background commands
(`manage_task`) read as "Checked background task", "Listed background tasks" or "Stopped
background task".

Antigravity shows native questions in the composer, including in Full Access. For ACP
sessions that identify Antigravity 1.5.0 or newer, steering sends the message to the active
session and lets its child work continue. Older or unidentified runtimes use interrupt and queue.

Antigravity gives the model only the smallest MCP tools that fit its per-session budget, so
large Synara tools such as `synara_create_threads` can be left out. Antigravity sessions
also get `synara_find_tools`, which returns any Synara tool's schema, and `synara_call_tool`,
which calls it by name with the same permission and approval checks as a direct call.

Antigravity file edits (`edit_file`, `write_file`) show a line-numbered diff once they finish.
Synara places the change by reading the edited file, and only reads files inside the session's
folders. When the change cannot be placed, for example in agy's own files under `~/.gemini`,
the row says "Diff unavailable"; the turn's checkpoint diff still covers project files.

If a prompt fails with `ACP connection closed`, check the Antigravity CLI log for the same time.
For a transport failure during a prompt, the local Synara server log records
`antigravity.acp.prompt_transport_failed` with the available bytes on the Antigravity profile volume,
when that measurement is available. If the CLI reports that the disk is full, free space on
that volume before sending a follow-up in the same conversation.

### Provider-native subagents

Antigravity shows native launch roles and prompts in the transcript. Child details appear when
the active provider profile records that the child belongs to that launch.

Each subagent a Claude, Codex or OpenCode agent launches gets its own child thread under the
task. Its brief, and any later message its launcher sends it on resume, opens the child thread as a
message marked as sent by the agent. A resumed Claude subagent continues on the same child
thread while its routing identity is retained. Claude bounds each inactive ownership cache to
200 recent entries, keeping live work, nested launchers and unfinished task owners pinned.
If an older identity expired, an explicit native task id on a resume recovers a child under that
identity; the previous child thread and its recorded history remain available. Work a subagent
starts itself (a background command, a monitor, a nested subagent) is recorded on that subagent's
thread; the parent thread keeps only each subagent's own start,
progress and outcome. A nested subagent's thread hangs off the task like the others and records
the subagent that launched it as its source thread. A background subagent's final outcome
(completed, failed or stopped) updates the call that launched it.

Children are named after their description, nickname or brief, never after a provider id.
Codex multi-agent v2 encrypts spawn briefs, so its children are named after their task name and
open without a brief. Synara shows up to 20 provider-native subagents per turn and notes on the
parent thread when more ran.

You can message a running Claude native child from its own composer. Codex native children are
read-only: Codex multi-agent v2 requires its parent agent to deliver child messages and rejects
direct app-server input. Finished native children are also read-only. These sends are rejected
before adding a user message, preserving the completed outcome. Ordinary delegated task
conversations keep their independent messaging behavior.

The parent transcript groups adjacent child launches from the same turn in one compact row at
their launch position; assistant narration separates groups. The row reads like a tool row: the
children's avatars and "Created subagent" or "Created N subagents", with a shimmering running
count while they work. It starts collapsed and preserves each invocation's status, elapsed time,
current step and short result. A row with a child still at work stays visible after the parent
turn ends, including while background children continue working, at the end of the answer just
above its actions and time; once every child settles, it folds into the turn's "Worked for"
disclosure with the rest of that turn's work. Work rows stack 14px apart and keep the same 14px
from the text around them.
While agents are active, an “N agents running” capsule above the composer counts them during
and after the turn; selecting it opens the Subagents list on the right, the same list the
Environment panel opens.
It replaces the duplicate floating running-card chip. In a child thread, it counts that child’s
nested agents, not its siblings. Background commands and monitors remain in the transcript
and sidebar background-work status; they do not count as agents. Stop all stays visible on a live header;
expanded rows show per-child controls, with Message on hover or keyboard focus. The header counts direct children and labels additional nested
subagents separately; their rows start collapsed. The sidebar lists top-level threads only;
child threads are reached from the card, Environment and the Subagents dock. Opening one shows it
in a split to the right of the chat that launched it, in place of the Subagents list, so that chat
keeps its width. If the adjacent column already contains two chats, the child opens below its
launcher. Opening another subagent swaps the available subagent pane, and a subagent already on
screen gets focus. Child threads link back to
their launcher, show agent-sent briefs as cards and mark the completed answer delivered to it.

After a successfully completed Codex turn, Synara retires that turn's internal tool credential.
Once native background work settles, it keeps the app-server process alive, unsubscribes the
native conversation, verifies that Codex unloaded it, and resumes the same conversation with
a fresh credential. The credential is sent through the app-server pipe as thread configuration;
Synara does not put it in the shared Codex config or the child process environment.
This avoids process startup and initialization between ordinary replies while preserving
the rejection of stale tool requests. It still reloads the native conversation and its MCP clients.

If additional native threads remain loaded, native unloading or resume cannot be verified, or
a turn was interrupted, failed, or aborted for inactivity, Synara uses the full process-restart
recovery path. You can continue in the same task. Idle provider processes still shut down after
5 minutes by default.

Codex runtime preparation preserves an unchanged private configuration file so repeated
session starts do not generate unnecessary config-change notifications. Changed content,
linked files, and overly broad file permissions still use atomic replacement.

### Claude Auto / 200k / 400k / 1M selection

The auto-compact selector chooses an override, not a measured context limit. Auto leaves the
window to Claude Code's settings and runtime. Explicit 200k, 400k or 1M targets are applied when the
Claude process starts. Changing this override resumes the same native conversation in a new
process once it is idle. Model-only changes, non-max effort, thinking and fast mode retain their
existing live controls; max effort also requires a restart.

On Claude CLI 2.1.259 and 2.1.274, the SDK's live `applyFlagSettings` accepts an auto-compact
window without updating the window used by the runtime. Synara therefore never announces that
live setting as applied. A replacement is refused while a turn, background task, workflow,
subagent, approval, question or send preparation is active. The existing session and event
ownership remain intact. Finish that work and retry; the desired selection remains saved.
Persistent TODO entries survive resume and do not by themselves block replacement.

The meter uses fresh runtime reporting for its denominator and percentage. The applied target
comes from the configuration event, including an explicit Auto state; when that history is
unavailable, Synara does not infer a target from a threshold. Output reserves, environment
settings and model caps can make the effective threshold differ from the target (for example,
967k for 1M, 367k for 400k or 167k for 200k). Old usage is invalidated after a new configuration or compaction.
The composer model button shows the observed budget after the model and effort, for example
`Fable 5.1 High (1M)`. Auto can show `(1M)` when matching-model runtime reporting supports it;
the tooltip still identifies Auto as the target. A pending change shows `(200k · 1M next)`.
A new thread or missing/mismatched runtime provenance shows the explicit choice as `(1M next)`;
an applied target with an unrecognized runtime budget is labeled `(1M target)`, not confirmed.
No budget is inferred from the model catalog. Compact layouts retain the suffix in the button's
title and accessible text alongside the hidden effort. Other providers are unchanged.
See [Claude context configuration](https://code.claude.com/docs/en/model-config#context-window-and-auto-compaction).

Restart/resume preserves the conversation and Synara's cache observations and counters, but
cannot guarantee a cache hit. The existing large cold-context preflight still applies after
resume. This behavior does not change SDK `snapshot` configuration: enabling prompt recording
with appended system instructions can change instruction freshness on resume and needs separate
validation. See the [implementation plan and evidence](claude-context-switch-plan.md).

### Claude prompt caching and resumed sessions

Synara uses the installed Claude Code runtime through the Agent SDK. Claude owns prompt caching,
session restoration, and automatic compaction. Resuming a saved conversation restores its history;
it does not restore an expired server-side cache. An unchanged prefix can still be reused after a
process restart while its cache remains valid. Leaving a process open does not refresh that cache.

A fresh Claude session becomes resumable only after the runtime emits conversation output.
If a handoff session needs a settings restart before its first message, Synara starts another
fresh session and keeps the prior transcript queued for that message.

The main-conversation cache policy applies to both CLI and SDK turns. The effective lifetime depends
on the account and Claude settings; Synara does not force a lifetime or change the selected model,
effort, or compaction threshold to reduce usage. See Anthropic's
[prompt caching documentation](https://code.claude.com/docs/en/prompt-caching).

Cache observations distinguish input outside the cache, cache reads, and cache writes. These are
token counts, not percentages of an Anthropic subscription allowance. A likely-warm observation is
an estimate, since changes to the model, tools, or conversation can invalidate a previously cached
prefix. Missing information remains unknown. The adapter preserves the last observation alongside
the native resume cursor and incorporates native resume metadata when the runtime provides it.

Compare equivalent CLI, SDK, and Synara runs before attributing a cache miss to the wrapper;
transcript file size and base64 image size are not model token counts.

Embedded Claude Code sends after a long pause without asking, and the first request then re-caches
the full history once, which on a large session can take several percent of a usage window. Synara
therefore asks by default: **Ask before resuming a long idle session** in Settings → Providers → Claude
is on unless you turn it off, and adds Claude Code's interactive resume prompt (checked against Claude Code
2.1.296): when Claude's context is at least 100,000 tokens and its last response is at least 70 minutes
old, whatever the cache state, Synara holds the next message a person sends before delivering it to the runtime.
The composer uses Claude Code's wording and choices: **Resume from summary (recommended)** compacts
first when supported, **Resume full session as-is** sends with the full history, and
**Don't ask me again** sends as-is and turns off **Ask before resuming a long idle session** in
Settings → Providers → Claude. **Cancel this send** keeps the message without sending it.
Like Claude Code, which asks only in interactive sessions and never in headless or SDK runs, messages
from agents (such as a coordinator) and automations are never held, and neither is `/compact`.
The held message and attachments survive reconnects and
server restarts; cancelling keeps the message in the conversation. An unresolved request blocks
automatic queue promotion for that task, while other tasks can continue.
Creating a hold and marking its session ready is one atomic operation: a stop, archive, deletion,
or rollback recorded after the original request prevents a delayed cache check from restoring it.

This check also covers long pauses in an existing process. A model change on the next send is not
held by itself, as in Claude Code. Selecting a different model or provider from an existing Claude conversation shows a dismissible
tip above the composer, using the same strip as Auto-fix CI. It appears only for a pending
selection before sending, including follow-ups during an active turn. It disappears once the
composer accepts the message for sending or queues it, or when switching back. A blocked
handoff keeps it available for a later send. The wording distinguishes Claude model changes
from context transferred to another provider; it does not predict a percentage of the
subscription allowance or require confirmation. A pending large-context review takes precedence.
Checking does not switch the native model or overwrite its cache evidence. It uses saved observations because some
Claude runtimes provide their resume hook only after the first prompt has been delivered. Older or
imported sessions without timing evidence remain unknown, so a warning cannot be guaranteed for
them. The check makes no model request to keep a cache warm or measure its state.

The context popover offers **Compact now** when the installed runtime supports `/compact` and the
task is idle. This uses Claude's native summarization with the current model and settings. It can
reduce the history sent after a long pause; it also processes the existing history once, so running
it after the cache expires can itself consume substantial usage. Automatic compaction and the
selected context threshold remain under the existing Claude settings.

**Resume from summary** keeps the held message separate from `/compact`. Synara releases it only
after a matching native compaction boundary and successful completion. Failure or interruption
keeps the message on hold. If delivery is uncertain, Synara does not automatically repeat the send.
See [cache recovery behavior and verification](claude-cache-recovery.md) for the implementation
boundaries and remaining live validation.

### Claude client identity

Synara tells Claude Code which app is driving it. Eligible Claude processes start with
`CLAUDE_AGENT_SDK_CLIENT_APP=synara/<version>`, which the
[Agent SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript#options) documents for
identifying an app, and with `CLAUDE_CODE_ENTRYPOINT=synara`, which Anthropic does not document.
The SDK version stays visible in every request. Model, effort, prompt, tools and approvals are
unchanged.

The Agent SDK otherwise labels its processes `sdk-ts`, and `claude -p` labels them `sdk-cli`.
Users of several Claude Code front ends have measured those labels using the five-hour usage
window faster than the Claude Code terminal for the same tokens
([anthropics/claude-code#97074](https://github.com/anthropics/claude-code/issues/97074)).
Anthropic has not confirmed the cause or said whether a custom entrypoint is supported, so the
effect on usage is not guaranteed and may change.

The identity applies to chat turns and to auxiliary text generation (titles, commit messages,
pull request text, recaps and similar) in every Synara flavor when all of these hold:

- The default Claude CLI and account are in use on macOS or Linux, with a Pro, Max or Team login.
- The most recent live CLI account check matches the local Claude profile. This comparison makes
  no extra sign-in or usage request. The on-disk readiness cache omits account identifiers, so
  after a server restart Claude keeps the SDK defaults until a live provider check succeeds.
  **Settings → Providers → Refresh status** runs one.
- No custom account route is configured: no provider-instance home, environment or binary path,
  no API key or token in the environment, and no conflicting entry in Claude settings.

Chat turns also keep the SDK defaults in Auto mode, in multi-folder projects and for launches the
user did not send, such as goal continuations, reviews and usage-limit recovery. A launch the user
asked for outside an ordinary send (`/compact`, a handoff to the default Claude account, resuming
their own message from a summary, opening an idle chat) counts as a chat launch, because later
turns reuse that process. A running process keeps the identity it started with. For a linked
worktree, the Git pointer must name the checkout that holds the server's project root, compared
after resolving symlinks, and both checkouts must pass the settings check. The main checkout is
never added as a tool directory.

Outside the SDK entrypoints Claude Code changes some defaults. Synara pins them so the identity
adds no requests: the Artifacts opt-in in Settings stays authoritative, background memory
consolidation stays off, and auxiliary generation supplies a session name so Claude Code does not
spend a request naming it. Auxiliary generation still sends a few hundred more prompt tokens per
call than under `sdk-cli`.

To restore the SDK defaults, start Synara with `SYNARA_CLAUDE_CHAT_IDENTITY=0` in its environment.
No profile or database edits are needed. The server logs `claude.chat_identity_enabled` at startup
while the identity is on, and `claude.session.synara_chat_identity` for each chat session that
uses it.

To compare usage yourself, run blocks of equivalent tasks with distinct inputs of the same size
with the switch on and off, alternating the order across windows. Keep the account, CLI version,
model, effort and tools matched, avoid other usage on the account, and read the five-hour and
weekly percentages from the same source at block boundaries. The meter moves in whole points, so
a block must move it by several points before the rates can be compared.

### OpenCode

Synara detects the server protocol with a read-only `GET /api/info` request.
V2 uses native `/api` session and MCP endpoints. V1 retains the legacy `/session`
endpoint family and must pass a `GET /provider` readiness check. An HTML app shell
is not API readiness. The V1 SDK (`1.18.31`) and V2 client (`2.0.25`) are pinned
exactly — bump them deliberately, never by range.

The `opencode` executable resolves from `PATH` first, then the standard install
locations (`~/.opencode/bin`, `~/.bun/bin`, npm/pnpm/yarn global bins, Homebrew,
Volta, asdf, mise, proto, Deno, nvm/fnm). Set an explicit binary path in
provider settings only when the install lives somewhere else entirely.

OpenCode's `task` tool creates a child session per subagent. Synara routes that session to its own
child thread, so it appears in the Environment panel's **Subagents** row and the right-dock list
whether it ran in the foreground or the background, instead of being listed as a background command.
The child thread's brief, streamed reply, tool rows and turn outcome arrive on that thread; stopping
the parent session aborts its child sessions too. A subagent that keeps running after its launching
call returns is reported as a live task (and keeps the runtime alive) on both the V2 and the legacy
tool-event streams. When the OpenCode server exits or the runtime is stopped, its live tasks are
retired as stopped or failed rather than left running, so no row outlives the work it described.

### Claude turn plan

Claude Code no longer offers its own task-list tools (`TodoWrite`, `TaskCreate`, `TaskUpdate`) to
models newer than Opus 4.7, Sonnet 4.6, and Haiku 4.5, so those sessions never reported a plan.
Synara gives Claude sessions its own `synara_update_plan` tool instead, the same way Claude Desktop
offers `update_plan`. Its schema is always loaded rather than deferred behind tool search, and its
description tells the model when to keep a plan; Synara adds nothing to the system prompt. Each
accepted call replaces the turn's task list, and a turn that ends normally checks off the steps
still open. An interrupted or failed turn keeps them as they were. Only Claude sessions are offered
the tool: providers with a native plan, such as Codex, keep their own. Older Claude models that
still use the native task-list tools keep working as before.

### Claude Artifacts, `/design` and `/slides`

Claude Code keeps [Artifacts](https://code.claude.com/docs/en/artifacts) off by default for Agent
SDK sessions, so `/design` and `/slides` cannot publish until the host opts in. Turn on **Settings →
Providers → Claude → Artifacts and /slides** and start a new session; Synara then launches
Claude with `CLAUDE_CODE_ARTIFACT=1`. Claude's own requirements still apply: a claude.ai login on a
Pro, Max, Team, or Enterprise plan, Claude Code 2.1.234 or later, and an organization policy that
allows Artifacts. While Artifacts are off or unavailable, the composer marks both commands with a
warning that explains what is missing. Published pages are hosted on claude.ai; Claude returns the
link in its reply.

Where the composer offers Synara Design, Synara's own `/design` takes the name: it hides Claude's
`/design` from the menu and a typed `/design <brief>` asks the agent for a new Synara Design
instead. Claude's `/design` remains on surfaces without Synara's (dock chats, Kanban, and while
Synara Design access is still loading); `/slides` is unaffected.

## Provider profiles and terminal commands

Provider settings can define multiple independently routed instances of any supported provider.

The one-time import from older browser settings adds missing explicit provider
instances. Existing server records keep their name, enablement, launch
overrides, and credentials. Use Settings to edit or remove the server's
instances.

Each enabled instance receives a stable command in newly opened or restarted Synara terminals, for
example `claude-work`, `codex-personal`, or `pi-team`. The command is an executable shim on `PATH`,
not a zsh or bash function, so it behaves consistently from zsh, bash, fish, shell scripts, and
child processes. Bare commands such as `claude` and `codex` keep their existing meaning.

The generated name comes from the provider and stable instance ID. A portable command override can
be configured without tying terminal behavior to the editable display label. Profile shims are
scoped to Synara terminals; Synara does not edit `.zshrc`, `.bashrc`, or other global shell files.

Use **Import directory** in the desktop provider settings to reference an existing provider account
directory. Import is non-destructive: Synara does not move or copy the selected directory. Known
provider roots use their native setting (`CODEX_HOME`, Claude's config directory, or Pi's agent
directory); other providers use the profile-directory mapping shown in settings. Remote browser
sessions can create the same profile manually because a browser cannot safely pick a directory on
the server machine.

A non-default Oh My Pi instance, or one with its own environment, runs under a private home in the
Synara state directory and does not inherit ambient provider credentials, like Pi. **Agent
directory** (or the profile directory) sets `PI_CODING_AGENT_DIR`. Sessions, forks, model and command
discovery, imported history, and the instance's terminal command all use that account.

Synara does not renew Claude logins in the background. A Claude turn can still meet an expired
login: the API answers HTTP 401, for example when another process sharing the account redeemed the
single-use refresh token first. Synara then runs `claude auth status` in that session's account
environment, one run at a time, and re-prompts the turn once in place. This is the only place Synara
runs that command. A second 401 fails the turn and restarts the Claude process as before. Sessions
that authenticate with `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, or `CLAUDE_CODE_OAUTH_TOKEN` are
not retried, because `claude auth status` cannot renew those.

Sensitive environment values are never serialized into terminal shim files. Directory-backed
authentication works directly. A profile that depends only on a secret environment credential
still works for managed Synara runs, but its named terminal command requires that credential to be
available through a secure runtime mechanism rather than an on-disk shim.

### Sign in from account settings

**Sign in** opens Synara's existing interactive terminal in a settings dialog. It launches the
resolved provider executable directly with the account environment; it does not rely on a profile
shim being available in an external shell. Account edits already being saved settle before launch.
The login runs in an empty directory on the Synara server machine, rather than in your project.
Browser/remote clients still need to complete the provider's browser or device authorization on the
appropriate machine. Synara never submits browser credentials or accepts consent prompts for you.

| Provider      | Entry point                     | Human steps                                                 |
| ------------- | ------------------------------- | ----------------------------------------------------------- |
| Codex         | `codex login`                   | Browser/account authorization                               |
| Claude        | `claude auth login`             | Login method, browser/Apple/organization authorization      |
| Cursor        | `cursor-agent login`            | Cursor browser authorization                                |
| Devin         | `devin auth login`              | Devin/Windsurf/enterprise login selection and authorization |
| Antigravity   | `agy login`                     | Browser sign-in or pasted code, credential-store consent    |
| Grok          | `grok login`                    | Browser or displayed authorization steps                    |
| Factory Droid | `droid`                         | Startup prompts and browser/device pairing                  |
| OpenCode      | `opencode auth login`           | Model provider selection and OAuth or API-key onboarding    |
| Pi            | `pi`, then **Sign-in options**  | Startup prompts followed by model provider selection        |
| Oh My Pi      | `omp`, then **Sign-in options** | Startup prompts followed by OAuth/key selection             |

Antigravity's login opens Google's page in your browser. When agy prints the link and asks for a
code instead, paste the code, or the address of the page it lands on, into the sign-in window. The
**Antigravity** row in **Settings → Agents** offers **Sign in** while agy has no confirmed login, and
**Install** while agy is missing.

An additional Antigravity account keeps its sign-in in agy's file store. Its login, chats and
background checks all run as if over SSH: agy also picks its file store over SSH, so each account
keeps its own sign-in even on agy releases that ignore Synara's file-store setting. Over SSH agy
prints the sign-in link instead of opening a browser, and Synara opens it for you. Tools a chat
runs see the same SSH session, so they may print sign-in links instead of opening a browser.

The default account keeps the OS keychain, which agy leaves for a file over SSH, so agy opens its
page itself, with your own home. When the Synara server itself runs over SSH, agy prints the link
for this account too, Synara opens it, and the login gets no forwarded display, so no second
browser opens on it. Windows is unchanged.

When another provider's account has its own home directory, its login still opens the sign-in
page in your browser with your own home. Synara puts a small opener ahead of `open` and
`xdg-open` on the login's `PATH` for this, because a browser started with the account's home
cannot reach your keychain or browser profile.

A signed-out agy whose input looks like a terminal can start Google's sign-in in the browser, as
`agy --print` does. The usage and model checks Synara runs in the background give agy a closed
pipe as input, so a signed-out account reports that it needs sign-in instead of opening a browser
window on every check. From agy 1.5.22 the usage check runs `agy usage`, which reports a missing
sign-in without starting one.

Pi-family **Sign-in options** sends the native `/login` TUI command after you have completed startup
prompts. It is never passed as a model prompt. OpenCode accounts configured for an external server
must authenticate on that server; Synara reports this instead of changing a local account.

For Antigravity, Synara runs `agy login` when `agy --help` lists it (Antigravity 1.5.17 and newer).
It prints the Google sign-in link on one line, so the terminal opens it whole; older CLIs keep the
interactive `agy` start screen. The sign-in terminal disables Antigravity's self-updater, as managed
sessions and status checks already do, so the executable is not replaced during sign-in.

For local OpenCode sign-in, Synara checks `auth login --help` and adds `--standalone` when supported.
The private login server uses the selected account's home and XDG directories without connecting
to another account's background service. Legacy CLIs keep `auth login`. Authentication terminals
use the embedded renderer's terminal and color capabilities, including when the server inherited
`TERM=dumb` or `NO_COLOR`.

For non-default native Devin, Antigravity, and Droid accounts, the first launch saves isolated home
and credential-directory environment settings so later managed sessions and health checks use the
same account as the login. Imported directories and explicit environment values retain precedence.
These account environments block ambient API credentials; explicitly configured secrets remain
available to managed sessions and the selected login process, and are never written into terminal shims.

Antigravity account limits appear in **Settings → Usage**. Synara runs the official CLI quota
report in the background with the selected account, using the sign-in already managed by Antigravity:
`agy usage --json` on agy 1.5.22 or newer, and `/usage` in print mode on older releases.

On macOS, managed Claude accounts keep the system home and username for Keychain access.
Separate `CLAUDE_CONFIG_DIR` and `CLAUDE_SECURESTORAGE_CONFIG_DIR` values isolate each account;
login, chats, health checks, and usage use the same resolved account directories. A Claude home
path, including the default account's, keeps the system home on macOS and uses `<home>/.claude` as
both directories, so that account has a Keychain sign-in of its own instead of sharing the `claude`
login used in a terminal. Its sessions stay in `<home>/.claude`, and a sign-in previously saved
there as a file keeps working; Claude reads that account's `.claude.json` from the same directory.
A `HOME` set in an account's environment variables still replaces the home and can select a
different macOS Keychain. Prefer a home path or separate config and secure-storage directories.
Existing credential files are left in place. If an older sign-in saved credentials under `unknown`
or in a private Keychain, sign in again from the account settings; Synara does not copy or
delete Keychain entries.

Claude's account status says **Signed in locally** when the CLI reports stored authentication.
This is not a guarantee that Anthropic will accept the next request. Usage authentication errors
are shown on the matching account in Settings. Inference-only tokens, including tokens from
`claude setup-token`, can run chats without the `user:profile` scope required for live usage.
Tokens injected inside wrapper scripts are not visible to the usage reader.
Restoring an account's appearance and enablement defaults preserves its display name.

**Cancel / close** stops the login process and deletes its terminal history. Sign-in output is kept
in memory while the window is active and is not persisted as a terminal log. Cancellation does not
log out or remove credentials already saved by the provider. Closing errors stay visible and can be
retried. Reconnecting to a completed attempt does not launch it again; use a new **Sign in** attempt
to retry. Synara only reports **Authenticated** when the account's server health check confirms it;
providers without a verifiable login-status probe can continue to show an unknown status.

Entry points checked against provider documentation and the installed Pi CLI source on 2026-10-02:
[Codex](https://developers.openai.com/codex/cli/reference#codex-login),
[Claude](https://code.claude.com/docs/en/cli-reference),
[Cursor](https://cursor.com/docs/cli/reference/authentication),
[Devin](https://docs.devin.ai/cli/enterprise/devin-auth),
[Antigravity](https://www.antigravity.google/docs/cli/install/),
[Grok](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/02-authentication.md),
[Droid](https://docs.factory.com/droid-cli/quickstart),
[OpenCode](https://opencode.ai/docs/cli/),
[Pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md),
[Oh My Pi](https://github.com/can1357/oh-my-pi/blob/main/docs/providers.md).
Actual provider authentication and packaged Windows behavior require separate qualification; the
launch tests use disposable CLI fixtures and do not authenticate personal accounts.

### Usage analytics

**Settings → Usage → Analytics** starts with the last 30 local calendar days. The open
panel refreshes every five minutes. Cost is an API equivalent, not a subscription bill.
Changing the period also changes the comparison window. Neither window determines whether
a different turn gets a price.

- **Synara** counts its own turns. A reported cost covers only that provider's turn.
  Otherwise a known input/output split and a matching price allow an estimate. Codex
  uses session counter differences, including cache reads and writes. A long-prompt
  rate requires a verified request size. Claude can use several models in one turn.
  Per-model costs are used when they reconcile with the total. Older multi-model results
  retain the turn cost under the selected model, or unknown if it cannot be identified.
- **This Mac** includes sessions run outside Synara. For Claude and Codex, readable
  usage replaces that provider's projected counts to avoid counting the same work twice.
  Claude includes managed accounts in the current app's state directory. Repeated
  response blocks contribute once. Codex uses identified requests when available and
  falls back to older token snapshots. Deleted files and custom homes outside these
  locations can leave gaps. These files are local to the analytics view.

Both scopes count Antigravity from the conversation databases agy keeps
under `~/.gemini/antigravity-cli/conversations`, read-only, including the homes Synara keeps for
other accounts. Each request's input, cache-read and output tokens and its model come from there:
agy only reports its context size to Synara, which undercounts. Both scopes count Synara's own
Antigravity chats this way; a chat whose conversation is not on this machine, such as one from an
account with a custom home folder, keeps Synara's figure. **This Mac** also adds the agy sessions
Synara did not start, such as ones run in a terminal. agy reports no cost, so tokens are priced at
Google's API list prices (LiteLLM) and shown as estimated; a model without a list price shows
**No price** in the Cost view. The database format is agy's own and undocumented; a format Synara
cannot read leaves Synara's own figures in place. When Synara purges a chat, its archived usage
keeps only a local digest to avoid counting the same agy conversation twice. For date ranges
with older archives that lack this association, This Mac keeps Synara's Antigravity counts and
omits additional standalone agy sessions to avoid counting the same work twice.

## Switching providers

A [provider handoff](https://www.trysynara.com/docs/workflows/handoffs) allows another provider to
continue the task and work in the same environment with the context Synara passes to it.

Continue task, Resume task, workflow resumes, and plan follow-ups use the same handoff eligibility checks
as Send. A refused plan handoff keeps the thread's runtime and interaction modes; a refusal
caused by background tasks uses the existing stop-or-wait notice. Editing a queued message
after a handoff restores the current provider and an access mode it supports.

Use handoffs deliberately. Review the working tree before and after changing providers so ownership
remains clear.

When a provider cannot resume its native conversation, Synara can continue from a bounded transcript
summary. The existing recovery activity reports how many messages that summary omitted or shortened;
expand it to inspect the summary size and preview. Omitted content remains in the Synara conversation.
This fallback does not recreate provider-native tool results, reasoning, or cache state.

## When a provider is missing

Check these in order:

1. Does the executable run from a fresh terminal?
2. Is the provider authenticated?
3. Is the expected executable on `PATH`?
4. Is a custom binary path configured incorrectly?
5. Does the installed runtime version support the required integration?
6. Does restarting Synara refresh the provider status?
7. Does the provider itself report a service or account error?

Continue with the [troubleshooting hub](https://www.trysynara.com/docs/troubleshooting) when the
runtime works independently but remains unavailable in Synara.

Use the dedicated [provider guides](https://www.trysynara.com/docs/providers) for exact
installation, authentication, verification, capabilities, update paths, and provider-specific
failure checks.

## Cancel a blocking question

Blocking questions show **Cancel** whether or not they offer choices. Cancel applies to
the whole pending request, including any later questions in the same set. Once an
answer or cancellation is being submitted, the form disables Cancel until the
request settles. For OpenCode V1, cancellation uses `question.reject` and answers use `question.reply`.
V2 uses the owning session’s native form cancellation/reply endpoints. External, hidden,
or conditional V2 fields remain visible with a cancellation action and a direction to
complete the form in OpenCode. Requests retain their task and provider-session scope.

## Codex asynchronous questions

On Codex versions and models that expose `request_user_input_async`, Synara shows
a question-mark capsule labeled with the number of questions. Opening it reuses
the same question form as blocking prompts: numbered choices, previous/next
navigation, and a separate text answer. Closing the capsule preserves the current
answer draft. A suggested answer is never submitted automatically. The composer
remains available and the agent can continue working while the question is unanswered.

The shared form keeps blocking prompts' existing auto-advance behavior. Async
questions require an explicit submission and scope keyboard shortcuts to the
opened form, so separate questions and the main composer cannot consume each
other's input.

Questions and submitted answers are stored with the assistant message. Refreshing
or restarting Synara restores that state. Concurrent submissions are admitted once
by the server; a second client refreshes the accepted answer. Normal turn-delivery
errors remain visible on the conversation, as for any other user message.

Rolling back a turn or reverting a checkpoint that removes an answer reopens its
question. Formatted question replies do not offer plain-text edit-and-resend, so
the capsule and the submitted message cannot show different answers. Answer updates
preserve the original assistant message's completion time and turn summary.

### App-server protocol

Verified with codex-cli **0.154.0**, its generated experimental TypeScript schemas,
and an isolated native app-server session:

- `request_user_input_async` is a model-facing tool, not a client RPC. It emits
  `item/started` and `item/completed` for an `agentMessage` with
  `delivery: "async"` and `questions: [{ title, options }]`, and immediately
  returns to the agent. `options` may be null for a free-text-only question.
- The answer is an ordinary user message containing the questions and answers.
  Synara uses its existing turn dispatch: `turn/steer` with `expectedTurnId` while
  a turn is active, and `turn/start` once the turn has finished. The existing
  dispatch path also handles the turn finishing while the answer is being sent.
- This differs from `item/tool/requestUserInput`, which carries a JSON-RPC request
  ID and uses a response with an answer map. Its `isBlocking` field and deprecated
  `autoResolutionMs` do not define the native asynchronous tool's answer path.
  The inline asynchronous cards never enter Synara's pending approval/input queues.
- Synara does not force a model or enable experimental model features. Older
  app-server versions retain their existing text and blocking-question behavior;
  malformed structured questions fall back to the provider's message text.

Scope: native Codex questions in a top-level conversation. Other providers and
subagent question routing are outside this implementation.

Sources: [OpenAI app-server documentation](https://developers.openai.com/codex/app-server),
[upstream asynchronous tool handler](https://github.com/openai/codex/blob/b0d95427c2443e90998f48065902309187564085/codex-rs/core/src/tools/handlers/request_user_input_async.rs).

## Passive results from delegated tasks

Use `synara_capabilities` with `instanceId` for a specific provider account's catalog. The
response lists `runtimeModes` and `compatibleRuntimeModes` for the caller. The Agent Gateway
requires Full access to delegate to Antigravity. The gateway enforces this before creating
a thread or worktree. An external OpenCode
server configured by URL does not receive the thread-scoped Synara MCP credential.

Ordinary Synara threads may submit successive creation batches in the same active turn, up
to 20 tasks across all batches on that destination. Use a new `requestId` for each phase and
repeat the exact ID and arguments for a retry. Hub work continues to use its existing durable
task keys and worker queue.

A batch that a local, ordinary thread creates for itself resumes that thread when every initial
run has finished; see the continuation rules below. The creation result's `completion` field
says whether the batch is armed (`resumesCreator`) and what the creator should do next. When it
is not armed, or the same turn must use the results, the orchestrator must keep calling
`synara_wait_for_threads` with the returned `runIds` until `allTerminal` is true, then read and
synthesize the results. Results the creator reads itself, through a terminal wait or by reading
a finished child with `synara_read_thread`, are not delivered to it again, and a wave it has read
completely does not resume it. A timeout reports progress; it is not completion. Each call polls for up to 30
seconds. For a queued start, the call follows the original message until a provider run ID
exists. If the call returns a null run ID, a later wait resolves the currently queued or latest
turn for that thread. If summary collection exceeds its budget, the response still includes the
known states and run IDs. Use the returned `readThread` action to retrieve the result. Native
provider subagents use their provider's own completion mechanism. Neither launching work nor opting
into passive receipts is a substitute for collecting required results before ending the turn.

An authenticated agent can pass `notifyCreatorOnComplete: true` to
`synara_create_thread`, or on individual entries in `synara_create_threads`.
The default is off. The destination is always the authenticated creating task;
there is no destination-ID parameter, and the new task remains standalone.

Synara persists one result for the initial message/run when it completes, fails,
or is interrupted. The creator sees an attributed activity with the child and
run IDs, up to 2,000 characters of final response (with truncation indicated),
and a `synara_read_thread` reference for the full result. Delivery does not start,
queue, steer, or interrupt a creator turn, and does not update human-message
recency. The result is supplied as untrusted reference context on a subsequent
human-started turn, or on the follow-up that resumes the creator; rejected sends retain it, retries keep their assignment, and
uncertain sends remain held by the existing delivery-reconciliation mechanism.
Context is bounded to 16,000 characters per send. When the stored results exceed it,
Synara shortens the longest summaries so that up to 20 results arrive together, each
marked as truncated; further results drain over subsequent human turns. Native control commands, reviews, and steering do not
consume completion context.

This option covers only the initial delegated run. Approval/question waits and
provider idle alone are not completion. A provider session that ends before the
initial run's turn starts is reported as an interruption or failure only once it
has stayed ended for 30 seconds without being restarted for that request: Codex
can close a session while it starts and Synara resumes it, and that run is
reported when it finishes. A goal set during the initial run keeps
the child working: Synara reports that run's own outcome with a note that the goal
is still in progress, never as goal completion. Later conversational turns do not
produce further notifications. External MCP integrations cannot opt in because
they have no authenticated creating task.

Asynchronous continuation is the default on a local, ordinary thread: `resumeCreatorOnComplete`
is on unless the creator passes `false`, for example for independent threads whose results it
does not need. Asking only for passive delivery with `notifyCreatorOnComplete`, creating
a Kanban task, and a creator with an active goal leave it off. Synara durably collects a receipt
for each initial run in the batch. It starts one agent-originated follow-up once the creator
thread is idle on a completed turn; batches created by several calls in one turn share a
single follow-up, started when all of them have finished. A batch whose remaining children
wait on an approval or a question does not hold the others back: the finished batches start
the follow-up, and that batch starts its own when it finishes. A newer message or turn does not cancel the follow-up: it
then follows the turn the creator is idle on. A changed account or approval mode, Stop or a
failure on the turn the follow-up follows, snooze, or archive supersedes it. Releasing the
creator's idle provider runtime while the batch runs does not. The follow-up
names the child threads and carries their stored results as untrusted reference data, within
the same 16,000-character bound. A result the creator already read itself, from a
`synara_wait_for_threads` outcome that carried its summary or a default `synara_read_thread`
of the child, is not delivered again, and a batch it has read in full starts no follow-up.
Remote creation and Hub work use their existing result delivery.
A human-started turn can arm a follow-up, and so can a turn that a follow-up started, for at
most four automatic follow-ups in a row after one human message. Past that limit, and in any
other turn such as an automation run, the default does not arm and an explicit `true` is
refused; the agent delegates and waits within its own turn.

`synara_send_message` takes a `mode`. The default `auto` never interrupts: it starts an idle
thread, steers a running turn where the provider supports native steering, and otherwise waits
for that turn. `queue` always waits for the running turn. `steer` may stop a running turn on
providers without native steering so the message runs next. Hub and mate follow-ups sent with
`auto` to a worker that is mid-turn follow the same rule: they join its running turn where the
provider steers natively and keep the worker's slot, so adding context never takes another slot,
even when every slot is busy. A message a thread sends itself always waits for its next turn.
The result's `dispatched` reports the mode used.

A message from another thread on the same computer ends with a line naming that thread (title
and ID), saying that an agent and not the user sent it, that it grants no extra permissions, and
whether the receiving thread can reply. A reply is refused when the sender runs with more access,
or in the local checkout while the receiver is in a worktree. Provider commands such as
`/compact`, Hub work, messages a thread sends itself and messages from another computer are
delivered without that line. Nothing caps how many messages two threads exchange.

Delivery survives restart and duplicate events. An archived or deleted creator
is not reopened; the result remains in the child and delivery is recorded as
unavailable. Delivery is checked approximately once per second.

## Keep Awake on macOS

Keep Awake is off by default. On supported macOS hosts, Settings can keep the
computer awake either for the server lifetime or while an agent turn is running.
The server owns a `caffeinate -dims -w <server PID>` assertion; switching off or
shutting down terminates it, deleting the last active thread releases its agent
lease, and the native PID watch releases it if the server crashes. It does not change persistent macOS power settings.
