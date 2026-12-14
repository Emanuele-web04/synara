// FILE: data/changelog.ts
// Purpose: Curated Synara release notes powering the public /changelog page.
// Layer: static data (server-importable). Mirrors the in-app "What's new"
//        changelog from the Synara desktop app, newest release first.
// Note: To add a release, prepend a new entry. `date` is rendered verbatim,
//       so keep the format consistent (e.g. "Jun 4").

import {
  archivedFeature,
  archivedRelease,
  type ChangelogEntry,
} from "@synara/shared/releaseHistory";

export type { ChangelogEntry, ChangelogFeature } from "@synara/shared/releaseHistory";

export const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = [
  {
    version: "2.2.0",
    date: "Dec 13",
    features: [
      {
        id: "build-a-website-in-chat",
        title: "Build a website in chat",
        description:
          "Ask for a self-contained HTML page, open its thumbnail in the right dock and request changes while you preview it. Anyone can save an HTML copy locally, including people using Synara without an account.",
      },
      {
        id: "turn-a-local-page-into",
        title: "Turn a local page into an Artifact with Alto",
        description:
          "Choose Make public on the card or in the dock to create a private draft. Closing the confirmation leaves it private. Without Alto, Keep local returns to your work and Upgrade to Alto opens plan settings.",
      },
      {
        id: "point-to-the-exact-change",
        title: "Point to the exact change you want",
        description:
          "Ask a supported agent for an HTML or React JSX Artifact. Select an element in the preview and send a comment from the composer. For example, pick a chart legend and ask the agent to move it below the plot.",
      },
      {
        id: "share-one-revision-at-a",
        title: "Share one revision at a time",
        description:
          "Choose Share → Publish page to share the displayed revision. Anyone with the link can interact without signing in. Visitors cannot edit the page or see the chat. Further changes stay private until you choose Update public page, which keeps the link.",
      },
      {
        id: "control-how-long-a-link",
        title: "Control how long a link works",
        description:
          "Revoke link disables the current URL. Publishing again creates a fresh one. Revoke before deleting the chat, since deleting a chat leaves its published page online. Signed-in creators can still revoke links and export HTML after Alto expires.",
      },
      {
        id: "design-for-a-self-contained",
        title: "Design for a self-contained page",
        description:
          "Bundle the data and code your page needs. Published pages block external dependencies and network requests, and visitor changes reset on reload. Hosting pauses after the Alto renewal grace period and resumes on renewal for links you kept.",
      },
      {
        id: "work-directly-with-a-mate",
        title: "Work directly with a Mate",
        description:
          "A Mate can check the linked checkout, inspect the branch and local changes, edit files and run checks in the current chat. It can continue an existing task or delegate work that needs its own workspace. Provider permissions still apply.",
      },
      {
        id: "run-up-to-12-tasks",
        title: "Run up to 12 tasks across Mates",
        description:
          "One Mate can now run several delegated tasks at once. The shared default rises from 3 to 8. A saved value of 3 also becomes 8 on upgrade. Choose 1–12 in Settings → Mates → Parallel tasks to adjust it. Ordinary Hubs keep their limit of 8. Paired clients can read the host’s ceiling.",
      },
      {
        id: "add-context-while-a-task",
        title: "Add context while a task runs",
        description:
          "A Mate or Hub coordinator can pass a correction to a running Codex, Claude or Pi worker in the same task slot. Other engines queue the message. Retrying delivery after the turn ends no longer sends the same instruction twice.",
      },
      {
        id: "keep-cursor-working-through-follow",
        title: "Keep Cursor working through follow-ups",
        description:
          "Send another message while a Cursor Mate starts or works. Messages wait in the composer and go out in order as turns finish, so typing a follow-up no longer restarts the running turn. You can still choose Steer or Stop yourself.",
      },
      {
        id: "follow-a-task-to-completion",
        title: "Follow a task to completion",
        description:
          "See live activity in the Mate chat and get a recap tied to the completed turn. If the recap fails, the Mate can still report observed results and link the task or pull request. An unrelated reply no longer hides the update.",
      },
      {
        id: "reuse-watches-and-catch-delayed",
        title: "Reuse watches and catch delayed reminders",
        description:
          "Asking for the same active schedule again reuses it. If the chat is busy when a one-time check comes due, the check can wait up to an hour for the conversation to free up.",
      },
      {
        id: "state-a-preference-once",
        title: "State a preference once",
        description:
          "An explicit preference in English or Italian can qualify for Mate memory in a single message. Memory settings and filters for credentials and requests to forget still apply.",
      },
      {
        id: "decide-when-to-open-a",
        title: "Decide when to open a pull request",
        description:
          "Review the branch and project on the task card. Yes now opens the PR and Not now leaves it unpublished. Mates reuse existing PRs, preserve draft status and wait until the PR is ready before asking about a merge.",
      },
      {
        id: "create-a-mate-from-scratch",
        title: "Create a Mate from scratch",
        description:
          "New mate starts blank. Set the name, role, appearance, instructions, projects and engine on one screen. Choose “Use a preset” to fill untouched fields. Choose Blank to remove just the preset’s contributions. Create points out any missing fields.",
      },
      {
        id: "open-connectors-from-the-mates",
        title: "Open Connectors from the Mates sidebar",
        description:
          "The footer reads MCP connected when at least one connector is connected. Select it to manage connectors on this computer. Stop all remains in the app menu and each Mate’s menu.",
      },
      {
        id: "open-images-below-a-mate",
        title: "Open images below a Mate reply",
        description:
          "Attachments, Markdown images and local image links appear together under the message. Click a preview or press Enter to open the viewer. If a preview is unavailable, the original link remains usable.",
      },
      {
        id: "reopen-a-delegated-task-in",
        title: "Reopen a delegated task in its project",
        description:
          "Opening Synara on a delegated Mate thread keeps the sidebar in the right project without briefly switching to Hubs or listing the task twice. In WebKit, mascot eyes follow the curved face while idle and working, respecting reduced motion.",
      },
      {
        id: "keep-mate-conversations-in-synara",
        title: "Keep Mate conversations in Synara’s Codex history",
        description:
          "SynMate and custom Mate coordinator chats resume in Synara’s private Codex store. Existing chats carry context into a private thread on the next turn. Earlier Codex entries stay untouched. Ordinary chats, Hubs and delegated tasks keep their usual history.",
      },
      {
        id: "play-a-local-video-directly",
        title: "Play a local video directly in a reply",
        description:
          "Supported video links and file references in assistant replies now include a player. Playback starts when you choose it. The filename still opens the file and its menu, and hosts without streaming support offer a download.",
      },
      {
        id: "seek-through-a-render-while",
        title: "Seek through a render while work continues",
        description:
          "If a render replaces a video while you watch, Synara checks that each requested range belongs to the same file revision. This prevents a seek from stitching together frames from different exports, including over a remote connection.",
      },
      {
        id: "archive-finished-child-threads-together",
        title: "Archive finished child threads together",
        description:
          "With Nest agent-created threads enabled, archive a parent from the sidebar to include its finished nested work. Restore it to bring back just the threads archived with it. Drafts, pinned or snoozed threads, active work and tasks waiting for input or usage recovery stay separate.",
      },
      {
        id: "clear-activity-in-one-click",
        title: "Clear Activity in one click",
        description:
          "Use the double check mark beside the Activity filters to mark everything as read. It applies across projects even when a project filter is active. The same action remains in the menu.",
      },
      {
        id: "see-progress-on-a-slow",
        title: "See progress on a slow launch",
        description:
          "A progress indicator appears below the logo after 1.5 seconds. On macOS, Synara reuses memory while checking the database backup after an update. Recovery reads the affected threads first and can fall back to the full history.",
      },
      {
        id: "recover-from-a-temporary-alto",
        title: "Recover from a temporary Alto check failure",
        description:
          "Mates, Hubs and Inbox distinguish an unavailable check from a confirmed refusal. A previously verified account keeps its existing paid period and offline grace while Synara retries. Mates and Inbox can refresh without reconnecting the whole session or repeating your actions.",
      },
      {
        id: "track-costs-across-model-switches",
        title: "Track costs across model switches",
        description:
          "Usage now assigns reported costs to the turn and provider that produced them, reconciles Claude response blocks and estimates uncovered requests individually. Long-prompt rates apply only when request size is known. Consented daily reports group trends by provider and model, with custom names grouped under Other.",
      },
      {
        id: "resume-codex-conversations-more-reliably",
        title: "Resume Codex conversations more reliably",
        description:
          "When two sessions try to continue the same conversation, Synara now records ownership before making the lock visible. A second session can no longer mistake a lock still being created for an abandoned one.",
      },
      {
        id: "check-the-current-idle-provider",
        title: "Check the current idle provider defaults",
        description:
          "The provider guide now reflects the existing behavior. By default Synara keeps at most one idle provider process warm and stops it after 90 seconds of inactivity.",
      },
      {
        id: "reduce-background-subscription-checks",
        title: "Reduce background subscription checks",
        description:
          "Desktop refreshes now ask only for access status. Opening Settings still fetches the full plan catalog, and checkout checks remain independent. Overlapping refreshes can share a successful lookup after checking the account again.",
      },
      {
        id: "keep-live-activity-updates-in",
        title: "Keep Live Activity updates in sync",
        description:
          "The account service now reads watched turns and completion preview recipients together. Both lists reflect the same moment in time. Polling frequency and notification delivery stay the same.",
      },
      {
        id: "store-published-pages-in-a",
        title: "Store published pages in a private R2 bucket",
        description:
          "Operators can opt into private object storage without changing share links. Synara checks access on each view and verifies copied pages before switching storage. SQL-only deployments remain supported. Back up both stores before migrating.",
      },
      {
        id: "check-artifact-limits-in-the",
        title: "Check Artifact limits in the web build",
        description:
          "A new build check verifies that the web app reads the same Artifact size limit as the shared contracts. This catches packaging mistakes before they reach a release.",
      },
      {
        id: "read-usage-summaries-with-fewer",
        title: "Read usage summaries with fewer queries",
        description:
          "The account API can now fetch your usage summary in two database queries. The activity grid still covers 366 days, while lifetime totals include older activity. Existing databases retain their secondary index until operators verify the new queries.",
      },
    ],
  },
  {
    version: "2.1.0",
    date: "Dec 12",
    features: [
      {
        id: "stay-in-the-conversation-while",
        title: "Stay in the conversation while Mates work",
        description:
          "A Mate can send short updates before starting a task, asking a teammate or setting a watch. When its task ends, look in the same chat for the branch, pull request and checks it ran.",
      },
      {
        id: "pick-an-engine-once",
        title: "Pick an engine once",
        description:
          "Choose a provider and model from an idle Mate chat. The choice carries over to future sessions and scheduled check-ins. If saving fails, the chat tells you.",
      },
      {
        id: "follow-a-handoff-in-either",
        title: "Follow a handoff in either chat",
        description:
          "The receiving Mate gets a message with the brief and runs its own tasks. The sender shows who took the work and summarizes the outcome without repeating the other conversation.",
      },
      {
        id: "review-a-pull-request-in",
        title: "Review a pull request in chat",
        description:
          "A finished task can ask whether to merge its PR. Choose Yes, merge to approve that exact revision or Not now to dismiss the request. GitHub restrictions and any enabled merge proof still apply.",
      },
      {
        id: "watch-for-changes-and-share",
        title: "Watch for changes and share project notes",
        description:
          "Mates can watch PR checks, a branch tip or a URL and wake when the result changes. They can capture project facts from new messages and share notes across the team.",
      },
      {
        id: "know-which-mate-needs-you",
        title: "Know which Mate needs you",
        description:
          "Notifications identify the sender. A late result from a superseded turn stays quiet, and stopping work no longer produces a success recap. Working mascots glance around while keeping their heads still.",
      },
      {
        id: "start-a-hub-in-one",
        title: "Start a Hub in one step",
        description:
          "Retry an interrupted setup and open the coordinator chat directly. Activity brings decisions, workers and tasks together. Context keeps the Library, memory and linked repositories in one place.",
      },
      {
        id: "switch-hubs-without-losing-your",
        title: "Switch Hubs without losing your place",
        description:
          "Late responses no longer replace the current Hub or a newer document revision. Search the Library one page at a time. Restoring a Hub leaves chats you had already archived alone.",
      },
      {
        id: "pair-a-phone-with-a",
        title: "Pair a phone with a headless host",
        description:
          "Run synara remote code on a linked server to get a single-use code and a terminal QR code. The CLI waits for the device and prints approval instructions when needed. Headless Linux is in early access.",
      },
      {
        id: "manage-connectors-from-a-paired",
        title: "Manage connectors from a paired device",
        description:
          "On a compatible iPhone or iPad, add a remote connector by URL or from the catalog, reconnect it or remove it. This requires a loopback sign-in redirect. Servers without sign-in connect immediately without desktop confirmation. Stdio and proposals stay on the computer.",
      },
      {
        id: "reconnect-after-a-network-interruption",
        title: "Reconnect after a network interruption",
        description:
          "The host frees connection slots held by phones that stopped responding. Stream renewal keeps the old stream until a replacement is ready, and an abnormal disconnect can trigger a fresh connection.",
      },
      {
        id: "type-an-ssh-destination-directly",
        title: "Type an SSH destination directly",
        description:
          "Add Host accepts user@host and user@IPv4 alongside existing OpenSSH aliases. You can connect without creating an alias first.",
      },
      {
        id: "steer-without-splitting-the-conversation",
        title: "Steer without splitting the conversation",
        description:
          "Messages sent during a response stay with the live turn. Queued and steering messages appear once, including when a split pane changes width. Older saved conversations keep their original grouping.",
      },
      {
        id: "fix-a-failed-prompt-in",
        title: "Fix a failed prompt in place",
        description:
          "If a turn fails before producing output, edit and resend its original request. A completed conversation can also move to another provider while its old session restarts.",
      },
      {
        id: "see-what-a-script-actually",
        title: "See what a script actually called",
        description:
          "Code Mode shows the MCP tools invoked inside an execute step and updates them as work progresses. File chips ignore multiline tool output, and links containing several file URLs open the first target.",
      },
      {
        id: "bring-a-terminal-beside-the",
        title: "Bring a terminal beside the chat",
        description:
          "Press ⌘⌥J on macOS or Ctrl+Alt+J on Windows and Linux to open the right terminal or hide it again. Bind rightDock.toggle to reopen the last pane. Closing the final tab collapses the dock.",
      },
      {
        id: "toggle-the-sidebar-with-s",
        title: "Toggle the sidebar with ⌘S or Ctrl+S",
        description:
          "The editor still saves while its controls have focus. Windows and Linux terminals keep Ctrl+S for the shell. The model picker also closes reliably on Escape, navigation and outside clicks.",
      },
      {
        id: "more-room-around-the-conversation",
        title: "More room around the conversation",
        description:
          "Move the floating browser into the bottom corner beside the composer when space allows. The scrollbar appears on hover or scroll. Updated sidebar contrast and spacing separate work summaries from answers, and chat stays mounted as split view loads.",
      },
      {
        id: "copy-designs-and-refresh-browser",
        title: "Copy designs and refresh browser permissions",
        description:
          "Copy as PNG keeps the clipboard action tied to your click or shortcut. Refreshing browser sources clears stale consent so an earlier choice cannot carry into a different session.",
      },
      {
        id: "sign-in-to-antigravity-and",
        title: "Sign in to Antigravity and track usage",
        description:
          "Start Google sign-in from Synara. Account checks and agent launches use the same home. Analytics reads per-request token and model data from local conversations, including outside sessions in This Mac.",
      },
      {
        id: "restore-codex-writing-tools",
        title: "Restore Codex writing tools",
        description:
          "Titles, commit messages and other generated text work with the stricter configuration checks in Codex CLI 0.177.1. Agents can also rename their own chat.",
      },
      {
        id: "recover-a-missing-claude-transcript",
        title: "Recover a missing Claude transcript",
        description:
          "Synara checks for a missing local conversation before sending the next turn. Eligible Claude chats and writing helpers now identify Synara as their client while keeping the selected model, effort and approvals.",
      },
      {
        id: "retry-a-failed-start-and",
        title: "Retry a failed start and stop busy agents",
        description:
          "A failed provider start no longer permanently blocks the thread. OpenCode sends the main stop request alongside subagent requests on shared servers. Pi waits for its model list before deciding a model is unavailable.",
      },
      {
        id: "more-predictable-git-operations",
        title: "More predictable Git operations",
        description:
          "Pull avoids racing a separate upstream fetch. A failed Git check reports the error, and Synara recognizes a plain folder even when Git prints messages in another language.",
      },
      {
        id: "less-repeated-work-in-long",
        title: "Less repeated work in long chats",
        description:
          "Synara reuses completed transcript rows while the live response grows, limits retained detail and reuses unchanged workspace snapshots. Repairs and relevant session changes invalidate cached data.",
      },
      {
        id: "release-memory-between-bursts-of",
        title: "Release memory between bursts of work",
        description:
          "The desktop backend can return unused heap memory after activity settles. Smaller caches and less frequent idle polling reduce background work while keeping stall detection active.",
      },
      {
        id: "start-safely-after-an-update",
        title: "Start safely after an update",
        description:
          "On supported Macs, Synara can clone the database before migration and compress the backup later. If cloning is unsafe it uses the usual snapshot. Low disk space gets a clear explanation, and interrupted replay resumes where it stopped.",
      },
      {
        id: "quit-with-a-clear-picture",
        title: "Quit with a clear picture of active work",
        description:
          "Quit immediately when the local backend reports no active work. If new work starts before you confirm, the list refreshes. Background tasks are listed separately. Closing a Mac window keeps work running.",
      },
      {
        id: "desktop-details-across-platforms",
        title: "Desktop details across platforms",
        description:
          "macOS fullscreen gives the sidebar controls their space back. Voice recording follows the latest microphone choice. Hyprland window controls work through the compositor, and Linux terminals do less work during launch and resize.",
      },
      {
        id: "more-reliable-tool-and-session",
        title: "More reliable tool and session setup",
        description:
          "Computer Paste uses a schema compatible with stricter tool validators. Provider launches filter environment keys consistently across letter cases, and ACP session replay uses one clock to decide when loading has settled.",
      },
    ],
  },
  {
    version: "1.1.1-beta.1",
    date: "Nov 2",
    features: [
      {
        id: "beta-languages",
        title: "Spanish and Simplified Chinese in Beta",
        description:
          "Choose English, Spanish, Simplified Chinese or System for the interface and native menus.",
        details:
          "User messages, code and provider output remain unchanged. Stable supports English and Spanish; an already loaded editor may need the offered guarded reload.",
      },
      {
        id: "recovery",
        title: "Keep work moving after interruptions",
        description:
          "Ordinary running chats can continue after an unexpected server shutdown. Queued messages and subagent work recover more reliably.",
        details:
          "Recovery checks saved work before repeating operations. Approvals, unanswered questions, native subagents and managed tasks keep their own recovery rules. Claude Stop reports success only after verified runtime retirement.",
      },
      {
        id: "usage-limits",
        title: "Resume after usage limits",
        description:
          "An optional provider setting lets supported Codex and Claude tasks continue after a verified usage-limit reset.",
        details:
          "Off by default. The execution computer must be running, and the same account and model must remain available. Stop, manual sends and account changes cancel the wait; unknown or ambiguous limits stay manual.",
      },
      {
        id: "chat-workspace",
        title: "Clearer chats and remembered panels",
        description:
          "Agent narration reads as prose, tool rows stay compact, and subagent rows show their model and effort. Each chat remembers its right-panel width.",
        details:
          "The new-chat action remains available without open tabs. Completed background work groups correctly, resumed timers stay accurate, and editor folders can be dragged into the composer.",
      },
      {
        id: "attachments",
        title: "Safer attachment recovery",
        description:
          "Failed photo preparation preserves your draft, private inline images recover safely, and desktop attachment uploads reach the correct server route.",
        details:
          "Unsupported native-review attachments are rejected without discarding work already accepted by the provider.",
      },
      {
        id: "providers-performance",
        title: "Provider fixes and lighter runtime state",
        description:
          "Pi supports current OpenAI sign-in while preserving existing SDK integrations. Cursor usage reads support safe-storage tokens. Runtime work retains less state and copies fewer computer frames.",
        details:
          "These are targeted reductions, not a whole-app memory or battery benchmark. Provider authentication and account isolation remain in force.",
      },
      {
        id: "offline-compaction",
        title: "Reclaim legacy database space offline",
        description:
          "The installed synara-compact-database command can compact a closed legacy database after verifying a private copy.",
        details:
          "Close every client first and supply the correct absolute database path. Scratch space is required; the command preserves retained rows and migration backups and never selects another app channel automatically.",
      },
      {
        id: "beta-catchup",
        title: "Catch up on workspace and recovery improvements",
        description:
          "Since the previous Beta: local project logos, visible first-goal startup, isolated OpenCode sign-in and compressed migration backups.",
        details:
          "Mac packages and update feeds enforce macOS 13. Native editing and MCP Connectors were already available in Beta. Beta retains its own identity, data home, diagnostics policy and update feed.",
      },
    ],
  },
  archivedRelease("1.1.0"),
  archivedRelease("1.0.9"),
  {
    version: "1.0.9-beta.1",
    date: "Oct 23",
    features: [
      {
        id: "native-editor",
        title: "An intelligent native editor in Synara Beta",
        description:
          "The Code OSS editor engine brings TypeScript and JavaScript completion, diagnostics, navigation, references, rename, quick fixes and refactors into Synara\u2019s existing editing surfaces.",
        details:
          "JSON, CSS and HTML retain language-worker features. Other languages retain editing and highlighting. The shared native buffer owns autosave, conflicts and undo; large lightweight previews retain their fallback. Stable keeps the previous editor. There is no extension host or alternate IDE workbench.",
      },
      {
        id: "javascript-debugger",
        title: "Launch or attach a JavaScript debugger",
        description:
          "Set breakpoints, step through code, inspect variables and watches, and read debugger output inside Beta.",
        details:
          "Launching runs trusted workspace code and downloads the checksum-pinned Microsoft JavaScript debugger on first use. Attach is limited to a Node inspector on the server machine\u2019s loopback interface. TypeScript entry points depend on native Node support; browser debugging, TSX and launch.json recipes are not included.",
      },
      {
        id: "handoff-recovery",
        title: "More dependable provider handoffs",
        description:
          "Send, Continue task and Implement use the same handoff path; queued messages follow the provider and model the chat now uses.",
        details:
          "Auto access-mode saves preserve pending switches. Background tasks still require an explicit stop before a switch can replace their runtime. Failed switches retain the source session.",
      },
      {
        id: "codex-context",
        title: "Recover Codex context and see runtime warnings",
        description:
          "A fresh session after a failed native resume receives the saved conversation context, including handoffs made before a first rollout exists.",
        details:
          "Recovery notices disclose omitted or shortened messages. Native Codex warnings appear in chat, and plugin catalog discovery stays isolated from live sessions. Retired gateway write credentials are renewed rather than reused.",
      },
      {
        id: "hubs-routing",
        title: "Hubs keep requests and follow-ups together",
        description:
          "Hub routing preserves original requests and attachments, gives delegated work stable task keys and avoids duplicate workers across retries.",
        details:
          "Coordinator and worker context have distinct roles and source labels. Ordinary follow-ups queue without interrupting; steering is reserved for immediate corrections. Non-Git workers can settle, and settings remain saveable after pausing or resuming.",
      },
      {
        id: "subagent-work",
        title: "Follow Devin background work and running agents",
        description:
          "Devin background work and subagents retain their task identity, permission ownership and state across native replay and session recovery.",
        details:
          "Running subagents appear above the composer. Orphaned agent tasks settle instead of remaining active indefinitely, and Claude child chats show the model reported by the child runtime.",
      },
      {
        id: "live-diffs",
        title: "Review complete captured changes while a turn runs",
        description:
          "Turn diffs can show the latest captured file-tool snapshot and complete Codex cumulative patches before completion.",
        details:
          "Previews use a captured baseline and exact patch revision, survive reconnects and retain Ignore whitespace. Unavailable or incomplete evidence is reported rather than reconstructed from later edits. Untracked nested repositories no longer prevent ordinary working-tree diffs.",
      },
      {
        id: "workspace-controls",
        title: "New chats and project actions stay close to your workspace",
        description:
          "The + after the chat tabs creates a new thread in the same workspace. Environment gains shared controls to create and edit project actions.",
        details:
          "Header actions are grouped, with visibility settings for Environment actions, Hand off and header actions. Cmd/Ctrl+W closes the focused chat tab or dock terminal; closing a chat tab does not stop its agent.",
      },
      {
        id: "navigation-focus",
        title: "Keep your place and keyboard focus",
        description:
          "Done and Archive choose the next chat within the active Space. Activity grouping survives remounts and reloads.",
        details:
          "New-chat creation validates the live sidebar target and preserves workspace defaults. Window activation, composer updates and terminal activation retain the control you selected. Large process tables no longer prevent idle terminal reuse; input is preserved as shell commands start.",
      },
      {
        id: "desktop-refinements",
        title: "Better Safari setup and Hyprland translucency",
        description:
          "Safari setup recognizes an existing Full Disk Access grant. Hyprland can back the translucent shell with compositor blur when blur is confirmed enabled.",
        details:
          "Other Linux sessions keep their existing window backing. Linux app artwork is installed per flavor so Stable and Beta icons stay separate. An unanswered Computer Use foreground prompt is reported as cancelled.",
      },
      {
        id: "idle-resources",
        title: "Release idle simulator and database resources safely",
        description:
          "Agent-booted simulators are released after owned work settles, while renewed and overlapping use retains its lease. SQLite reclaims deleted free pages conservatively.",
        details:
          "Simulator cleanup respects ownership. Existing databases may attempt a bounded rebuild after clean shutdown when free-space and disk-space thresholds permit; insufficient space or time defers it. Stopped Pi and Antigravity sessions recover through the normal next-turn path.",
      },
      {
        id: "since-last-beta",
        title: "All reliability work since the previous Beta",
        description:
          "Includes the 1.0.6 and 1.0.7 improvements to long conversations, parallel streams, provider model controls, live workspace refreshes and session recovery.",
        details:
          "Message edits retain a recovery snapshot before rollback. Devin and Grok model changes take effect on reload, stopped OpenCode sessions recover, and Beta connectors reuse rotated credentials on retry. Connectors remain Beta-only; all app identities, data homes and update feeds stay separate.",
      },
    ],
  },
  archivedRelease("1.0.8"),
  archivedRelease("1.0.6"),
  archivedRelease("1.0.6-beta.1"),
  archivedRelease("1.0.5"),
  archivedRelease("1.0.4"),
  archivedRelease("1.0.3"),
  archivedRelease("1.0.2"),
  archivedRelease("1.0.2-beta.1"),
  archivedRelease("0.9.1"),
  archivedRelease("0.9.0"),
  archivedRelease("0.8.4"),
  archivedRelease("0.8.3"),
  archivedRelease("0.8.2"),
  archivedRelease("0.8.1"),
  archivedRelease("0.8.0"),
  archivedRelease("0.7.3"),
  archivedRelease("0.7.2"),
  archivedRelease("0.7.1"),
  {
    version: "0.7.0",
    date: "Aug 5",
    features: [
      {
        id: "analytics-configuration-removed",
        title:
          "A review of the Synara codebase found an analytics configuration that came from the original T3 Code codebase when Synara was created as a clone in March.",
        description:
          "We did not add it, and we have no access to the PostHog project receiving the events.",
        details:
          "The configuration has been removed. Synara no longer sends remote product analytics. The events did not include prompts, source code, filenames, or file contents. We're sorry this wasn't caught earlier.",
      },
    ],
  },
  archivedRelease("0.6.7"),
  archivedRelease("0.6.6"),
  archivedRelease("0.6.5"),
  archivedRelease("0.6.4"),
  archivedRelease("0.6.3"),
  archivedRelease("0.6.2"),
  archivedRelease("0.6.1"),
  archivedRelease("0.6.0"),
  archivedRelease("0.5.5"),
  archivedRelease("0.5.4"),
  archivedRelease("0.5.3"),
  archivedRelease("0.5.2"),
  archivedRelease("0.5.0"),
  archivedRelease("0.4.2"),
  archivedRelease("0.4.1"),
  archivedRelease("0.4.0"),
  archivedRelease("0.3.9"),
  archivedRelease("0.3.8"),
  archivedRelease("0.3.7"),
  {
    version: "0.3.6",
    date: "Jun 30",
    features: [
      {
        id: "sonnet-5-support",
        title: "Sonnet 5 is here",
        description:
          "Synara now surfaces Sonnet 5 variants in the model picker, so Claude workflows can jump to the newest Sonnet generation right from the app.",
        details:
          "The release adds Sonnet 5 model variant metadata and keeps the new choices aligned with the existing provider/model catalog, including sidebar status and model-picker presentation polish.",
      },
      archivedFeature("cursor-launch-fallbacks"),
      archivedFeature("muxy-open-in"),
      archivedFeature("live-message-trail"),
      archivedFeature("clipboard-image-sharing"),
      archivedFeature("claude-credential-keepalive"),
      {
        id: "model-and-sidebar-polish",
        title: "Command rows and status icons got a polish pass",
        description:
          "Sidebar status icons, branded command rows, chat bubble padding, and tool labels were tightened for a more readable daily workspace.",
        details:
          "The release refines sidebar status presentation, brands command/tool rows more clearly, and trims chat typography spacing in dense transcript areas.",
      },
    ],
  },
  archivedRelease("0.3.5"),
  archivedRelease("0.3.4"),
  archivedRelease("0.3.3"),
  archivedRelease("0.3.2"),
  {
    version: "0.3.1",
    date: "Jun 26",
    features: [
      archivedFeature("tool-call-details"),
      archivedFeature("transcript-flow"),
      archivedFeature("multi-pane-navigation"),
      archivedFeature("keybindings"),
      {
        id: "provider-runtime-reliability",
        title: "Providers recover from more edge cases",
        description:
          "Codex, Grok, Cursor, OpenCode, and provider health paths are sturdier around runtime events, discovery, process cleanup, and idle sessions.",
        details:
          "Provider runtime ingestion now handles more canonical event shapes, provider service behavior has broader coverage, idle runtime cleanup was tightened, process runner handling is safer, and Codex review/compaction progress is easier to reconcile.",
      },
      archivedFeature("automation-approval-safety"),
      archivedFeature("desktop-update-hardening"),
      archivedFeature("icons-and-ui-polish"),
    ],
  },
  archivedRelease("0.3.0"),
  archivedRelease("0.2.41"),
  archivedRelease("0.2.4"),
  archivedRelease("0.2.3"),
  archivedRelease("0.2.2"),
  archivedRelease("0.2.1"),
  archivedRelease("0.2.0"),
  {
    version: "0.1.9",
    date: "Jun 12",
    features: [
      {
        id: "chat-workspace-folders",
        title: "Chats get Codex-style workspace folders",
        description:
          "Project chats now keep their generated files in clearer chat-specific workspace folders, making it easier to understand what belongs to each conversation.",
        details:
          "This release adds Codex-like workspace folder creation, associated worktree metadata handling, file-only workspace search, settings search deep links, and more defensive provider probing so workspace state stays more predictable across chat and editor surfaces.",
      },
      archivedFeature("transcript-turn-stability"),
      archivedFeature("browser-and-copy-flow"),
      archivedFeature("settings-and-density"),
      archivedFeature("editor-and-kanban-polish"),
      {
        id: "soccer-physics-playground",
        title: "A World Cup soccer ball playground landed",
        description:
          "There is now a playful soccer-ball physics view for experimenting with motion and interaction inside Synara.",
        details:
          "The new World Cup soccer ball physics playground adds a self-contained visual interaction surface, with follow-up formatting and server typecheck cleanup landed on main before the release.",
      },
    ],
  },
  archivedRelease("0.1.8"),
  {
    version: "0.1.7",
    date: "Jun 10",
    features: [
      archivedFeature("claude-fable-5"),
      archivedFeature("cursor-acp-discovery"),
      {
        id: "provider-usage-panels",
        title: "Provider usage is visible where you work",
        description:
          "Usage limits and pace now show up in the chat environment, settings, and compact controls for Codex, Claude, and Cursor.",
        details:
          "Synara now reads provider credentials and usage data through shared server parsers, normalizes snapshots, stores cached values in SQLite, and renders reusable usage rows, progress tracks, line lists, and settings panels in the web app.",
      },
      archivedFeature("composer-picker-polish"),
      archivedFeature("windows-titlebar-and-packaging"),
      archivedFeature("stream-recovery-and-memory"),
      archivedFeature("message-and-sidebar-fixes"),
    ],
  },
  archivedRelease("0.1.6"),
  archivedRelease("0.1.5"),
  {
    version: "0.1.4",
    date: "Jun 7",
    features: [
      archivedFeature("workspace-pinning-depth"),
      archivedFeature("environment-memory"),
      {
        id: "recent-view-switcher",
        title: "Jump between recent views faster",
        description:
          "A new recent-view switcher lets you move through recent chats, terminals, and workspace surfaces with keyboard-first navigation and visible keycap hints.",
        details:
          "Recent views are tracked in a dedicated store, activated through shared route logic, and covered by browser and unit tests so switching does not lose terminal/workspace state or collide with existing global shortcuts.",
      },
      archivedFeature("composer-mentions-drafts"),
      archivedFeature("resumable-desktop-updates"),
      archivedFeature("git-action-guardrails"),
      archivedFeature("claude-terminal-reliability"),
      archivedFeature("migration-and-release-hardening"),
    ],
  },
  archivedRelease("0.1.3"),
  archivedRelease("0.1.2"),
  {
    version: "0.1.1",
    date: "Jun 4",
    features: [
      archivedFeature("opencode-provider-depth"),
      archivedFeature("opencode-command-discovery-settings"),
      archivedFeature("desktop-update-recovery"),
      archivedFeature("chat-chrome-refresh"),
      archivedFeature("desktop-window-polish"),
      archivedFeature("markdown-and-transcript-performance"),
      archivedFeature("settings-back-navigation"),
      {
        id: "sidebar-section-toggles",
        title: "Chats and Workspace can be hidden",
        description:
          "New sidebar section toggles let you hide the standalone Chats footer list or the Workspace tab while keeping Threads always available.",
      },
      archivedFeature("legacy-database-repairs"),
      archivedFeature("opencode-visual-polish"),
      archivedFeature("settings-surface-cleanup"),
    ],
  },
  {
    version: "0.1.0",
    date: "Jun 3",
    features: [
      {
        id: "synara-home-migration",
        title: "Synara is now the default home",
        description:
          "The app now starts from `~/.synara`, carries the Synara environment variables through the desktop and server runtime, and safely imports existing legacy data on first launch.",
      },
      archivedFeature("desktop-platform-polish"),
      archivedFeature("dock-state-recovery"),
      archivedFeature("composer-picker-refresh"),
      archivedFeature("provider-runtime-fixes"),
      archivedFeature("daily-polish"),
    ],
  },
  archivedRelease("0.0.50"),
  archivedRelease("0.0.49"),
  archivedRelease("0.0.48"),
  archivedRelease("0.0.47"),
  {
    version: "0.0.46",
    date: "May 13",
    features: [
      archivedFeature("attachment-previews-stay-visible"),
      {
        id: "kilo-code-provider",
        title: "Kilo Code joins the provider lineup",
        description:
          "Synara can now launch and monitor Kilo Code sessions alongside Codex, Claude, Cursor, and OpenCode, with health checks, settings, mentions, handoff, and model compatibility wired through the app.",
      },
      archivedFeature("provider-ordering"),
      archivedFeature("opencode-snapshot-cleanup"),
      archivedFeature("diff-header-totals"),
    ],
  },
  archivedRelease("0.0.45"),
  {
    version: "0.0.44",
    date: "May 10",
    features: [
      archivedFeature("codex-generated-images"),
      archivedFeature("secure-local-image-route"),
      archivedFeature("provider-favorites"),
      {
        id: "thread-retention-cleanup",
        title: "Old inactive threads clean up after seven days",
        description:
          "A safer retention job now removes stale inactive threads in batches, publishes maintenance progress, protects running work and approvals, and compacts SQLite when enough space can be reclaimed.",
      },
      archivedFeature("websocket-and-server-polish"),
    ],
  },
  archivedRelease("0.0.43"),
  archivedRelease("0.0.41"),
  {
    version: "0.0.40",
    date: "Apr 29",
    features: [
      archivedFeature("visible-browser-use-webview"),
      archivedFeature("browser-panel-polish"),
      archivedFeature("plan-markdown-actions"),
      archivedFeature("split-pane-maximize"),
      archivedFeature("git-branch-pr-flow"),
      {
        id: "legacy-import-recovery",
        title: "Legacy imports heal themselves",
        description:
          "A new migration reconciles older imported legacy databases whose migration history skipped Synara schema changes, preventing missing-column crashes after import.",
      },
      archivedFeature("runtime-idle-cleanup"),
      archivedFeature("assistant-stream-stability"),
      archivedFeature("diff-copy-and-thread-details"),
    ],
  },
  archivedRelease("0.0.39"),
  archivedRelease("0.0.38"),
  archivedRelease("0.0.37"),
  archivedRelease("0.0.36"),
  archivedRelease("0.0.35"),
  archivedRelease("0.0.34"),
  archivedRelease("0.0.33"),
  archivedRelease("0.0.32"),
  {
    version: "0.0.31",
    date: "Apr 19",
    features: [
      {
        id: "provider-support",
        title: "Provider support is here",
        description:
          "Use multiple coding agents with provider-aware models and handoff support built into the app.",
      },
      {
        id: "custom-provider-binaries",
        title: "🛠️ Custom binary paths for every provider",
        description:
          "Point Synara at your own Codex or Claude binary when your setup lives outside the default install path.",
      },
      archivedFeature("assistant-selections-as-context"),
      archivedFeature("stronger-thread-continuity"),
      archivedFeature("stability-and-update-polish"),
    ],
  },
  archivedRelease("0.0.30"),
  archivedRelease("0.0.29"),
];
