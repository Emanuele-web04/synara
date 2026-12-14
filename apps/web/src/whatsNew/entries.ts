// FILE: whatsNew/entries.ts
// Purpose: Curated "What's new" changelog rendered in the post-update dialog
// and the settings Release history view.
// Layer: static data consumed by `useWhatsNew`, `WhatsNewDialog`, and
// `ChangelogAccordion`.
//
// Authoring guide
// ---------------
//   - Prepend new releases so the file reads newest-first (the UI sorts too,
//     but keeping the source tidy makes PRs easier to review).
//   - `version` must match `apps/web/package.json#version` exactly. The
//     logic compares versions as semver and only opens the dialog when the
//     installed build has a curated entry here.
//   - `date` is rendered verbatim — pick whatever format you want (e.g.
//     `"Apr 18"`, `"2026-04-18"`), just be consistent release-to-release.
//   - Each feature takes an `id` (stable, unique per release), a short
//     `title`, a marketing `description`, and optionally an `image`
//     (absolute path from `apps/web/public`, e.g. `/whats-new/0.0.29/foo.png`)
//     plus `details` for the longer technical note shown under the image.

import { archivedFeature, archivedRelease } from "@synara/shared/releaseHistory";
import type { WhatsNewEntry } from "./logic";

export const WHATS_NEW_ENTRIES: readonly WhatsNewEntry[] = [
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
    version: "2.0.0",
    date: "Dec 10",
    features: [
      {
        id: "mates",
        title: "Meet Mates, your team of AI collaborators",
        description:
          "Talk to SynMate, create specialist mates, and let them hand work to each other. Each mate has its own role, memory, chat, and customizable 3D mascot.",
        details:
          "Tasks run in their own worktrees, with progress, approvals, and a recap in your conversation. Mates are in Beta and require Synara Alto on Stable.",
      },
      {
        id: "mates-control",
        title: "Follow and control the work",
        description:
          "See hand-offs and task progress, choose whether a mate asks before starting, and stop individual work or all active mates.",
        details:
          "By default, up to three tasks run at once; you can choose 1–8 in Settings. Optional merge proof helps you review a pull request before you decide to merge.",
      },
      {
        id: "inbox-recaps",
        title: "Chat recaps in your Inbox",
        description:
          "Get a conversational recap when a chat finishes, and reply in the Inbox to keep the conversation moving.",
        details: "Inbox chat recaps are in Beta and require Synara Alto on Stable.",
      },
      {
        id: "provider-reliability",
        title: "More reliable providers and voice",
        description:
          "Pi sessions can use configured MCP tools, Claude model aliases stay aligned with the model that runs, and long voice recordings are transcribed in clips.",
        details:
          "Configure the active-turn inactivity timeout under Settings → Providers → Performance, including an option to turn it off.",
      },
      {
        id: "desktop-and-remote",
        title: "A calmer start and more reliable pairing",
        description:
          "First launch has fewer interruptions, macOS uses the dark app icon by default, and imported databases can pair devices again.",
        details:
          "The separate Synara Beta app is retired and will no longer receive updates. Its local data stays in place and is not imported into Stable.",
      },
    ],
  },
  {
    version: "1.8.1",
    date: "Dec 7",
    features: [
      {
        id: "desktop-updates",
        title: "Desktop update checks work again",
        description:
          "Synara restores the desktop updater initialization that could prevent Check for Updates from working in versions 1.7.5 and 1.8.0.",
        details:
          "If you are stuck on an affected version, install 1.8.1 over your existing app from the official download page. Keep your Synara data and settings; do not delete the data directory.",
      },
      {
        id: "remote-chat-handoff",
        title: "Continue a chat on another computer",
        description:
          "Copy a settled conversation and its Git workspace to an existing project on a paired computer, then continue there in a separate worktree.",
        details:
          "The source and destination checkouts stay intact. Both hosts need a compatible connection and a shared Git ancestor; attachments, host-bound references and oversized histories cannot be transferred.",
      },
    ],
  },
  {
    version: "1.8.0",
    date: "Dec 7",
    features: [
      {
        id: "idle-performance",
        title: "Less work when Synara is idle",
        description:
          "In an isolated desktop benchmark, total idle CPU fell from 2.288% to 0.273–0.407% after background polling was reduced.",
        details:
          "In a separate 20-chat switching fixture, median renderer memory after settling fell 14% over three runs; results vary by workload.",
      },
      {
        id: "faster-chat-switching",
        title: "Faster returns to long conversations",
        description:
          "In a Chromium fixture with 1,000 completed activities, returning to a conversation took a median 39.0 ms instead of 46.8 ms across five trials.",
        details:
          "Synara reuses more timeline and thread state, preloads likely destinations, and moves syntax highlighting off the main thread.",
      },
      {
        id: "images",
        title: "More images, lighter transcripts",
        description:
          "Attach up to 20 files to a message. Draft and queued images survive reloads using local browser storage, while sent image tiles load smaller thumbnails.",
        details:
          "In one screenshot fixture, 20 originals totaled 64 MiB and their thumbnails 219 KiB. Expanding an image still loads the original; older images fall back when a thumbnail is unavailable.",
      },
      {
        id: "claude-speed",
        title: "A quicker start for Claude drafts",
        description:
          "Synara can prepare Claude while you type a new draft and avoids redundant fresh-session probes.",
        details:
          "With a local replay server and the real Claude CLI, median time from Enter to the first rendered token fell from 500 to 337 ms in the measured fixture. Some draft modes start cold.",
      },
      {
        id: "secret-requests",
        title: "Share a secret through a private request",
        description:
          "When an agent needs a password or token, a private card lets you save it securely or decline without putting the value in the conversation.",
        details:
          "Synara provides the agent with a temporary file path. The secret is not stored in transcript events; temporary files are swept after 24 hours.",
      },
      {
        id: "agent-progress",
        title: "See more of your agents’ work",
        description:
          "Running forked Claude Skills show their step count and latest command. OpenCode background tasks and Antigravity checklists, failures, and file diffs are clearer.",
        details:
          "Hub worker waves can start independent workers concurrently. In a simulated four-worker fixture, median dispatch time fell from 376.1 to 96.3 ms.",
      },
      {
        id: "chat-controls",
        title: "More control while you work",
        description:
          "Hide a pending question to read the conversation without cancelling it, open folder references in your file manager, and access Synara Design with /design.",
        details:
          "Composer predictions reveal the full suggestion with Tab, and each chat keeps its own draft when you switch.",
      },
      {
        id: "providers-reliability",
        title: "More reliable providers and Remote",
        description:
          "Claude can retry once after refreshing an expired login; OpenCode reports background tasks and recovers more safely from startup timeouts.",
        details:
          "Claude’s 400k auto-compact context is supported, Antigravity shares its model catalog by account, and Remote can compress compatible WebSocket traffic.",
      },
    ],
  },
  {
    version: "1.7.5",
    date: "Dec 3",
    features: [
      {
        id: "smaller-desktop",
        title: "A much smaller desktop app",
        description:
          "In comparable unsigned Apple Silicon builds, the installed app fell from 625.1 to 361.5 MiB (42% smaller), and the DMG from 284.4 to 167.7 MiB (41% smaller).",
        details:
          "The update ZIP also fell from 257.5 to 152.4 MiB (41% smaller). Synara packages fewer dependencies and uses the Claude Code CLI you already have installed.",
      },
      {
        id: "faster-desktop-startup",
        title: "Start typing sooner after launch",
        description:
          "In a warm-start Apple Silicon benchmark with 300 chats and 14,406 messages, median time until typing was accepted fell from 1.86 s to 1.07 s (43% less time).",
        details:
          "The transcript appeared at 0.96 s instead of 1.86 s in the same comparison. A separate warm run under lighter load reached 0.96 s to typing. On the first launch with empty caches, median time was 2.46 s versus 2.27 s as the new cache was created.",
      },
      {
        id: "project-and-thread-import",
        title: "Find and import Claude Code and Codex chats",
        description:
          "Browse importable projects by account, search for conversations, or paste a session ID or resume command to bring in one thread. Synara finds its project, and you can locate folders that have moved.",
        details:
          "Onboarding offers import when conversations are found. Synara keeps imported Codex copies in its own history, and importing the same conversation again opens the existing copy.",
      },
      {
        id: "delegation-and-plans",
        title: "Follow delegated chats and plans as they run",
        description:
          "Open delegated threads from the transcript, Environment panel, or composer, and jump straight to a child that needs review. The parent agent normally resumes when the group finishes.",
        details:
          "Task lists show every step inline, with pending, running, and completed states. Busy Hubs reserve capacity for thread transcripts.",
      },
      {
        id: "html-and-gitlab",
        title: "Preview local HTML and read GitLab issues",
        description:
          "Open a local HTML file in the desktop file viewer and switch from Source to a sandboxed Preview. Inbox can list and open issues from GitLab repositories when glab is installed and signed in.",
        details:
          "GitLab issue access is read-only. Worktrees created from a chat can show Copying dependencies on supported macOS setups when the lockfiles match.",
      },
      {
        id: "computer-and-remote",
        title: "More responsive device controls and remote recovery",
        description:
          "iOS Simulator touches can proceed while observations are settling. macOS Computer Use types into fields with less overhead and checks the result of more native operations.",
        details:
          "Supported paired clients can approve connectors and complete compatible sign-ins. Unreachable Remote hosts retry less aggressively, and transient Account API failures can recover.",
      },
      {
        id: "chat-and-provider-polish",
        title: "Finer chat controls and steadier provider sessions",
        description:
          "Search Settings → Archive by chat title or project. Set reasoning effort with the composer bars, adjust the empty-chat backdrop intensity, and show up to four usage accounts in the sidebar.",
        details:
          "This release also improves Antigravity account isolation and Design tool access, OpenCode model discovery, ACP startup on Windows, and Linux window controls and icons.",
      },
    ],
  },
  {
    version: "1.7.0",
    date: "Nov 29",
    features: [
      {
        id: "lighter-multitasking",
        title: "Less memory with multiple active chats",
        description:
          "In an Apple Silicon benchmark with 10 chats and 4 streaming, total resident memory fell from 2.25 GiB to 1.74 GiB (23%). With 5 chats and 3 streaming it fell from 1.89 GiB to 1.62 GiB (14%).",
        details:
          "Synara does less rendering for hidden terminals and chats, reuses diff workers, and parks older idle provider sessions. These measurements used a scripted provider fixture and report RAM use during streaming.",
      },
      {
        id: "synara-design",
        title: "Design alongside your agent with Synara Alto (Pro)",
        description:
          "Ask an agent to create or edit a design, then work on the same canvas beside your chat or in the full editor. Organize designs into pages and frames, edit layers, leave comments, and export to PNG or PDF.",
      },
      {
        id: "responsive-ios-simulator",
        title: "More responsive iOS Simulator controls",
        description:
          "Drags follow your pointer in the live Simulator pane, and the video stream can recover without restarting the encoder. Device actions that leave the screen unchanged avoid a redundant settle wait.",
      },
      {
        id: "open-code-and-hub-subagents",
        title: "OpenCode subagent threads and more reliable Hub updates",
        description:
          "OpenCode subagents open as child threads in Subagents. Hubs avoid premature interruption notices and duplicate batch summaries, and coordinators can pick up late Git worker reports from the Library.",
      },
      {
        id: "projects-and-chat-controls",
        title: "Easier project setup and more control over chats",
        description:
          "Create a folder in the project picker or clone from GitHub onto a connected computer. Assign shortcuts to jump to open chat tabs 1–9, cap generated titles at 3–8 words, and choose square corners with the custom title bar on Linux and Windows 11.",
        details:
          "New chat tabs use the project's defaults. The terminal opens directly and the split-view chat picker can filter by chat title or project.",
      },
      {
        id: "browser-and-provider-reliability",
        title: "Better browser and provider recovery",
        description:
          "Compatible browser sign-ins survive a clean desktop quit, and HTML visuals work in connected-computer chats inside the desktop app. This release also fixes stuck Claude background indicators, duplicate Antigravity answers, and Devin CLI detection in packaged builds.",
      },
    ],
  },
  {
    version: "1.6.8",
    date: "Nov 25",
    features: [
      {
        id: "startup-search-and-download-size",
        title: "Faster startup and search, with smaller downloads",
        description:
          "On Apple Silicon, median backend cold start with an existing database went from 505 ms to 379 ms, and content search across 10,321 files went from 489 ms to 367 ms.",
        details:
          "The packaging improvements introduced in 1.6.6 carry forward. From 1.6.5 to 1.6.7, the published Apple Silicon DMG fell from 338 MB to 271 MB and the Windows x64 installer from 266 MB to 219 MB. A separate local Apple Silicon build comparison measured 27% fewer bytes in the installed app.",
      },
      {
        id: "remote-reconnect-and-pairing",
        title: "Faster Remote reconnects and more reliable pairing",
        description:
          "In an emulated 80 ms network, median reconnect fell from 583 ms to 341 ms. A separate cellular relay fallback simulation went from 2.00 s to 0.74 s.",
        details:
          "Remote pairing now tolerates up to one minute of forward clock skew on the connecting device while still requiring a fresh proof and approval on the host.",
      },
      {
        id: "claude-steering-and-import",
        title: "Steer Claude while foreground work continues",
        description:
          "A live steering message can move a blocking command or subagent into the background so Claude can read your follow-up. Claude imports also preserve dates for messages that were originally queued.",
        details:
          "In one live test with a long-running command, Claude answered the steer in 9.4 s, down from about 60 s. A steer sent during an ongoing model request still waits for that request to finish.",
      },
      {
        id: "empty-chat-backdrops-and-composer",
        title: "New chat backdrops and a clearer composer",
        description:
          "Choose Temple, animated Gradient, or Off in Settings → Appearance → Empty chat background. A soft tray groups the composer with its controls. Reduced motion keeps the backdrop still.",
      },
      {
        id: "live-tool-run-and-long-chat-activity",
        title: "Inspect tools while they run",
        description:
          "Expand the current tool summary while the active call stays in the working indicator. In long chats, recent thread-created and delegated-task cards now stay visible in the activity window.",
      },
    ],
  },
  {
    version: "1.6.7",
    date: "Nov 25",
    features: [
      {
        id: "windows-browser-cookie-import",
        title: "Sign in directly in the Synara browser on Windows",
        description:
          "Windows builds remove the native browser cookie reader. Sign in directly to your sites in the Synara browser. Saved logins and existing browser sessions remain available.",
      },
      {
        id: "startup-and-app-size-since-165",
        title: "Faster startup and smaller downloads since 1.6.5",
        description:
          "1.6.7 carries forward the startup and packaging improvements introduced in 1.6.6.",
        details:
          "In a Chromium benchmark, startup used 61 HTTP requests instead of 315, and median splash dismissal on an emulated slow link fell from 1.58 s to 0.71 s. In a local Apple Silicon comparison, the DMG was 22% smaller and the installed app used 27% fewer bytes.",
      },
      {
        id: "antigravity-question-answers",
        title: "More reliable Antigravity questions",
        description:
          "Question cards show the choices Antigravity sends. Selected choices and custom answers are returned using the IDs Antigravity expects.",
      },
      {
        id: "macos-backend-shutdown",
        title: "Clean backend shutdown on macOS",
        description:
          "The updater connection releases the backend so it can exit after completing shutdown.",
      },
      {
        id: "provider-usage-refresh",
        title: "More reliable Codex and Grok usage refresh",
        description:
          "Overlapping usage requests on the same account share a refresh lock, reducing conflicts when a provider rotates a refresh token.",
      },
    ],
  },
  {
    version: "1.6.6",
    date: "Nov 24",
    features: [
      {
        id: "smaller-desktop-download",
        title: "A smaller desktop app",
        description:
          "Synara ships fewer duplicate dependencies and unused packaged assets, reducing download size and disk use.",
        details:
          "In a like-for-like local packaging comparison on Apple Silicon, the unsigned macOS installer was 22% smaller, the updater ZIP was 21% smaller, and the installed app used 27% fewer bytes.",
      },
      {
        id: "faster-boot-and-streaming",
        title: "Faster startup and lighter streaming",
        description:
          "Synara loads fewer assets up front and does less database work while responses stream.",
        details:
          "In headless Chromium with 83 seeded chats, cold startup went from 315 HTTP requests to 61 and transferred 22.5% less HTTP data. On an emulated slow link, the median time to dismiss the splash fell from 1.58 s to 0.71 s. In a separate two-chat SQLite benchmark, streaming persistence took 8% less time.",
      },
      {
        id: "antigravity-workflows",
        title: "More control in Antigravity",
        description:
          "Use projects with multiple folders, answer native questions and approve tool requests in chat, steer supported live turns, and see account quotas and reset times in Settings → Usage.",
      },
      {
        id: "provider-session-reliability",
        title: "More reliable Devin and Claude sessions",
        description:
          "Devin reuses its saved CLI sign-in and reconnects granted tools when reopening a chat. Windows process tracking improves Stop and restart. Claude Code honors the selected profile’s native Auto-compact setting.",
      },
      {
        id: "stable-product-analytics",
        title: "Product analytics on Stable",
        description:
          "Stable desktop shares product analytics by default and explains the data in a one-time notice. You can opt out in Settings → Privacy. Prompts, chats, files, project names, and identity are excluded.",
      },
    ],
  },
  {
    version: "1.6.5",
    date: "Nov 22",
    features: [
      {
        id: "multilingual-chat-direction",
        title: "Better reading order in multilingual chats",
        description:
          "Each transcript block follows its dominant writing direction. A Persian, Arabic, or Hebrew paragraph can start with an English product name and still read right to left. Code and table columns keep their original order.",
      },
      {
        id: "opencode-reasoning-trace",
        title: "Keep OpenCode reasoning in activity history",
        description:
          "When an OpenCode turn ends, its streamed reasoning is saved as a Reasoning trace in the activity log.",
      },
      {
        id: "antigravity-planner-selection",
        title: "Keep your Antigravity planner selection",
        description:
          "Synara honors the selected Orchestrator planner when resuming. If your chosen planner is unavailable, you can select one that the session offers.",
      },
    ],
  },
  {
    version: "1.6.4",
    date: "Nov 20",
    features: [
      {
        id: "antigravity-connectors",
        title: "Use connectors with Antigravity",
        description:
          "Antigravity can use Synara tools and connected services such as Notion and Linear. Chat shows live tool activity, reasoning, and questions in the same format as other providers.",
        details:
          "Requires Antigravity CLI 1.5.0 or newer. Start a new session to pick up newly connected services.",
      },
      {
        id: "remote-thread-resume",
        title: "Resume Remote chats with less data",
        description:
          "A cached chat can catch up on its own changes after unrelated activity on the desktop. Synara still reloads the full chat when it needs a fresh snapshot.",
        details:
          "In a loopback benchmark with 400 chats and 1,500 messages in the active chat, one sparse catch-up returned about 2 KB, down from 676 KB. Median time to apply the update in the iOS Simulator fell from 73 ms to 55 ms.",
      },
      {
        id: "compact-chat-layout",
        title: "Smoother sidebars and more room in chat",
        description:
          "The Environment panel floats when chat gets narrow, overlay cards stay within the chat column, and the composer keeps the model name visible longer.",
        details:
          "In a Chromium profile with four empty chat tabs, sidebar open and close each went from 14–16 React commits to 3.",
      },
      {
        id: "codex-tool-summaries",
        title: "Cleaner Codex tool summaries",
        description:
          "Reasoning stays with the surrounding tool run without adding to its tool count. MCP startup failures and app-server logs stay in diagnostics. Failed tool calls and turns remain visible in chat.",
      },
      {
        id: "pull-request-attribution",
        title: "Optional pull request attribution",
        description:
          "New pull requests created through Synara include a Created with Synara link by default. Turn it off in Settings → Models & writing → Add Synara attribution.",
      },
      {
        id: "mac-worktree-setup",
        title: "Restore macOS worktree setup",
        description:
          "New worktrees start without cloned dependencies. Use your project setup script or install dependencies in the new worktree.",
      },
    ],
  },
  {
    version: "1.6.3",
    date: "Nov 19",
    features: [
      {
        id: "live-tool-activity",
        title: "See what your agent is doing",
        description:
          "The chat's working indicator shows the current tool call or tells you when the agent needs approval or an answer. Completed tool runs fold into readable summaries.",
      },
      {
        id: "long-chat-performance",
        title: "Open long chats faster",
        description:
          "Chats begin loading when you press a sidebar row, and the transcript reuses parsed Markdown as you scroll back.",
        details:
          "In headless Chromium benchmarks with seeded conversations, median first-open time fell 16–20%. Scripting time on a repeat scroll fling fell 19–29% in the four cases that measured it.",
      },
      {
        id: "mac-worktree-dependencies",
        title: "Start macOS worktrees with dependencies",
        description:
          "New worktrees can inherit installed dependencies through APFS clones when the lockfiles match. Project setup scripts still run as configured.",
        details:
          "On the Synara checkout used for the benchmark, cloning 13 dependency directories took 1.9–3.2 seconds. A warm Bun install in a fresh worktree took 6.5 seconds.",
      },
      {
        id: "codex-clarity",
        title: "Clearer Codex speed and startup",
        description:
          "The model picker shows when Ultrafast is selected. OAuth notices for your own MCP servers stay in diagnostics, while tool failures and Synara connector warnings remain visible.",
      },
      {
        id: "shell-and-runtime",
        title: "Integrated Zsh and runtime fixes",
        description:
          "The terminal respects changes to ZDOTDIR during Zsh startup and keeps Synara's managed CLI available after shell setup. This release also updates Bun and Electron.",
      },
    ],
  },
  {
    version: "1.6.2",
    date: "Nov 17",
    features: [
      {
        id: "local-video",
        title: "Play local videos",
        description:
          "Play and seek local videos in file previews and inline in chat, with download and retry options when playback is unavailable.",
      },
      {
        id: "codex-ultrafast",
        title: "Choose Codex Ultrafast",
        description:
          "Choose Standard, Fast or Ultrafast for Codex models that offer those speeds on your account.",
      },
      {
        id: "worktrees",
        title: "Faster, more reliable worktrees",
        description:
          "Worktree creation no longer waits for unrelated Git and GitHub refreshes, and copying local changes preserves relative symlinks.",
      },
      {
        id: "remote-and-iphone",
        title: "Synara for iPhone is in beta",
        description:
          "Discover the iPhone beta from Synara and remove empty Remote projects without deleting their files.",
      },
      {
        id: "reliability",
        title: "More reliable agents and capture",
        description:
          "Pi chats use their dedicated workspace, OpenCode refreshes changed model configuration, and macOS capture stops more reliably after work ends.",
      },
    ],
  },
  {
    version: "1.6.1",
    date: "Nov 17",
    features: [
      {
        id: "resume-task",
        title: "Resume an interrupted task",
        description:
          "Resume eligible stopped or interrupted work directly from the empty composer, without adding a new message to the conversation.",
      },
      {
        id: "provider-sign-in",
        title: "A clearer way to connect agents",
        description:
          "Guided provider sign-in helps you open the login link, enter a code when needed, and see when an agent needs attention.",
      },
      {
        id: "account-handoff",
        title: "Continue a chat on another account",
        description:
          "Hand off a started conversation to another account of the same provider while keeping the conversation in the same thread.",
      },
      {
        id: "usage-limits",
        title: "See and recover from usage limits",
        description:
          "A usage-limit card shows reset information and available resume controls. Automatic recovery now arms more reliably when eligible.",
      },
      {
        id: "activity-and-suggestions",
        title: "Find work and follow up more easily",
        description:
          "Activity shows the latest reply and groups multiple pull requests. Composer suggestions retry more reliably and can be accepted with Right Arrow as well as Tab.",
      },
      {
        id: "reliability",
        title: "More reliable startup and queued work",
        description:
          "Desktop startup recovers from an unanswered browser network-guard call, queued messages keep their order when leaving a chat, and supported simulator actions can boot a stopped simulator.",
      },
    ],
  },
  {
    version: "1.6.0",
    date: "Nov 15",
    features: [
      {
        id: "composer-suggestions",
        title: "Pick up the conversation faster",
        description:
          "After a reply, Synara can suggest a follow-up in the empty composer. Press Tab to insert it as an editable draft; it is never sent automatically.",
        details:
          "Suggestions use the current chat's supported provider and can be turned off in Settings → Chat behavior → Show suggestions.",
      },
      {
        id: "desktop-performance",
        title: "A lighter, faster desktop",
        description:
          "Synara starts less work up front, uses less memory in some workloads, and can quit faster after launch.",
        details:
          "In source-build tests on one Mac, three streaming Claude threads used 27% less process-tree memory, and a later startup optimization reduced median relaunch-to-typing by 12.8%. Results depend on the workload; packaged apps, Windows and Linux were not measured.",
      },
      {
        id: "chat-tables",
        title: "Read and copy chat tables",
        description:
          "Tables keep short values and numbers together, scroll horizontally when needed, and offer a Copy table action for their Markdown.",
      },
      {
        id: "pi-cli",
        title: "Install Pi separately",
        description:
          "Pi now uses your installed Pi CLI instead of a bundled SDK. Install the CLI to use Pi in Synara.",
      },
      {
        id: "reliability-polish",
        title: "More reliable work and clearer chats",
        description:
          "Long-running Claude commands stay in one activity row, worktree creation can finish on slow disks, and right-to-left questions and composer placeholders display more naturally.",
      },
    ],
  },
  {
    version: "1.5.4",
    date: "Nov 14",
    features: [
      {
        id: "multiple-pull-requests",
        title: "Manage multiple pull requests in one chat",
        description:
          "Link, view and manage several pull requests from the same thread, including stacked work.",
      },
      {
        id: "multi-folder-worktrees",
        title: "Use worktrees with multi-folder projects",
        description:
          "Add or remove source folders in Edit project and start worktree chats in multi-folder projects.",
        details:
          "Only the primary folder is isolated in the worktree. Additional folders remain live and changes in them affect the original folders.",
      },
      {
        id: "remote-reconnect",
        title: "Reconnect to your computers more easily",
        description:
          "Remote computers reconnect automatically when possible, and the computer picker offers a reconnect action. Folder browsing also recovers more gracefully from errors.",
      },
      {
        id: "background-tasks",
        title: "Keep track of background work",
        description:
          "Background tasks now live in the Environment panel. Status stays more accurate, and replies resumed by completed tasks are easier to follow and copy.",
      },
      {
        id: "safer-diffs",
        title: "Keep incoming Git history out of turn changes",
        description:
          "Turn diffs and file Undo avoid treating qualifying merged or checked-out history as edits, while retaining actual changes and conflict resolutions.",
      },
      {
        id: "skills-plans-reliability",
        title: "More reliable skills and Claude plans",
        description:
          "Typed and shared skills reach Claude and Codex more reliably, and Claude turn plans appear again. Temporary Cloudflare blocks are distinguished from sign-in failures; Claude retries blocked turns automatically.",
      },
      {
        id: "performance",
        title: "Less waiting and background work",
        description:
          "Synara starts more promptly, opens large threads with less backend work and avoids warming unused providers. The new-chat background pauses after five seconds without input.",
        details:
          "In a Linux source-build test with 20 open threads across 12 projects, median process-tree memory fell from 3,009 MB to 766 MB. Results depend on installed providers and workload; packaged apps and other platforms were not measured.",
      },
      {
        id: "chat-polish",
        title: "Clearer chat details",
        description:
          "The project appears beside the chat title when tabs are off, and images sharing a paragraph with text get their own row.",
      },
    ],
  },
  {
    version: "1.5.3",
    date: "Nov 12",
    features: [
      {
        id: "settings-accounts",
        title: "Find settings and manage accounts more easily",
        description:
          "Settings are grouped by purpose, with a dedicated Accounts page for provider sign-ins and a choice of default account for new chats.",
        details:
          "Search accounts and edit their settings separately. Resetting the agents list keeps your accounts and sign-in folders.",
      },
      {
        id: "subagent-work",
        title: "Follow subagents alongside your chat",
        description:
          "Open a subagent next to its parent conversation, and follow related agent-created threads together in the sidebar and Activity.",
        details:
          "Running subagents remain visible after the parent finishes. The running-agents indicator opens the Subagents list.",
      },
      {
        id: "calmer-chats",
        title: "Clearer conversations",
        description:
          "Tool activity and provider warnings are less noisy, questions use a compact composer, and choosing a starred model keeps its picker open.",
      },
      {
        id: "claude-usage",
        title: "Avoid unnecessary Claude usage",
        description:
          "New installs ask before resuming a large, long-idle Claude session and offer to continue from a summary.",
        details:
          "Existing installations keep their preference. Claude is also guided to avoid unrequested subagents when parallel work does not clearly help.",
      },
      {
        id: "account-reliability",
        title: "More reliable sign-in and Remote work",
        description:
          "Temporary account refresh failures no longer force a sign-out. Sign-in and background account requests handle delays and retries more gracefully.",
      },
      {
        id: "performance-recovery",
        title: "Less background work, smoother recovery",
        description:
          "Idle account polling and usage synchronization do less work, while interrupted chats and Remote project placement recover more reliably.",
        details:
          "Account API changes also reduce database and service round trips; their availability depends on the deployed service.",
      },
      {
        id: "browser-errors",
        title: "More useful browser automation errors",
        description:
          "Supported browser script failures provide a safe, actionable cause and guidance without exposing arbitrary page text.",
      },
    ],
  },
  {
    version: "1.5.2",
    date: "Nov 11",
    features: [
      {
        id: "linux-arm64",
        title: "Synara for Linux ARM64",
        description:
          "Download the new ARM64 AppImage alongside the existing x86_64 build. Each architecture uses its own update feed.",
      },
      {
        id: "usage-analytics",
        title: "Explore your usage",
        description:
          "The new Analytics tab in Usage & limits shows token and activity trends by provider, model and project, with API-rate costs.",
        details:
          "Costs are reported or estimated at API rates, not what your subscription bills. On a Mac, you can also include local Codex and Claude Code sessions.",
      },
      {
        id: "computer-settings",
        title: "Choose which computer to configure",
        description:
          "Select a connected computer in Settings to view and change its settings, and see the signed-in account for supported providers.",
      },
      {
        id: "chat-reliability",
        title: "More reliable chats and connections",
        description:
          "Account recovery, chat sends, queued work and Remote connections handle interruptions more reliably. Provider and checkpoint warnings now appear in the environment panel.",
      },
      {
        id: "desktop-refinements",
        title: "A smoother desktop experience",
        description:
          "macOS update preparation and shutdown are more reliable, simulator control stays active across chats, and onboarding and rate-limit messages are clearer.",
      },
    ],
  },
  {
    version: "1.5.1",
    date: "Nov 11",
    features: [
      {
        id: "stable-upgrade",
        title: "Upgrade older Stable databases safely",
        description:
          "The affected upgrade from an older Stable release now creates a migration backup and continues automatically.",
        details:
          "Only the exact known released history takes this path. Unrecognized database histories still require review, and backup and recovery safeguards remain active.",
      },
      {
        id: "remote-reliability-totals",
        title: "Optional anonymous Remote reliability totals",
        description:
          "With product sharing enabled, Synara counts approved pairings, live Remote connections, reconnects, connection timeouts and unexpected crashes.",
        details:
          "These separate daily totals contain no account, device or installation identifiers, chat text, file contents or error messages. Stable sharing stays off by default. Crash reporting is best-effort.",
      },
      {
        id: "website-alto-checkout",
        title: "Start Alto checkout from the website",
        description:
          "Choose a monthly or yearly plan on the Synara pricing page and verify your account by email before checkout.",
        details:
          "The checkout is linked to the verified Synara account. Account credentials stay out of the website response.",
      },
    ],
  },
  {
    version: "1.5.0",
    date: "Nov 10",
    features: [
      {
        id: "remote-connections",
        title: "Connect to your agents with Synara Alto",
        description:
          "Pair computers running Synara on macOS, Windows x64, or Linux x64. Open remote workspaces, steer chats and handle approvals on the computer doing the work.",
        details:
          "Sign in to the same Synara account, open Connections and approve the pairing on the source computer. Keep it online for live work. The managed connector on a Mac requires macOS 15 or newer. iPhone and iPad support is coming soon.",
      },
      {
        id: "private-inbox-history",
        title: "Read your saved Inbox recaps offline",
        description:
          "A signed-in computer automatically saves daily activity recaps to your private Synara account. Open Inbox → Saved recaps to read them when the source computer is offline.",
        details:
          "Saved recaps include project names and activity totals. They do not include prompt or chat text and never appear on your public profile. You can delete a saved recap from the history.",
      },
      {
        id: "public-profile",
        title: "Share your Synara profile",
        description:
          "Alto lets you publish a profile at trysynara.com/@handle and choose what appears on it.",
      },
      {
        id: "daily-fixes",
        title: "More reliable browser and Git actions",
        description:
          "Browser automation keeps in-flight requests alive, unstaging a rename handles both paths, and Windows terminal paths and local images resolve correctly.",
      },
      {
        id: "account-and-interface",
        title: "Simpler sign-in and clearer settings",
        description:
          "A redesigned sign-in helps you connect your devices. The interface uses English, and Restore defaults counts both theme packs and the system UI font.",
      },
    ],
  },
  archivedRelease("1.1.0"),
  {
    version: "1.0.6-remote.39",
    date: "Oct 28",
    features: [
      {
        id: "remote-photo-transfers",
        title: "Send photos to another computer",
        description:
          "Photos and files now reach the computer that owns your remote chat. Switching computers keeps each upload and cancellation on its original destination.",
      },
      {
        id: "remote-image-previews",
        title: "Reliable remote image previews",
        description:
          "Open, download and retry remote images. Previews recover expired access without shifting the conversation, and fullscreen failures keep a clear way to retry.",
      },
    ],
  },
  {
    version: "1.0.6-remote.38",
    date: "Oct 28",
    features: [
      {
        id: "remote-thread-quick-actions",
        title: "Manage chats on any computer",
        description:
          "Pin, archive or mark a connected computer's chat done directly from its row. Hover or focus reveals the same controls as local chats, with consistent icon sizes.",
      },
      {
        id: "remote-done-undo",
        title: "Undo remote Done",
        description:
          "Marked a remote chat done by accident? Undo stays visible in the controlling window and restores the chat on its original computer.",
      },
    ],
  },
  {
    version: "1.0.6-remote.35",
    date: "Oct 26",
    features: [
      {
        id: "cloudflare-security-update",
        title: "Cloudflare security update",
        description:
          "The bundled connection helper is updated to cloudflared 2026.10.3 with the certificate trust fix.",
      },
      {
        id: "private-image-recovery",
        title: "Keep images with their replies",
        description:
          "Eligible local images are saved privately with completed replies, so moving or deleting the original later does not remove the picture from the conversation.",
        details:
          "Images stay in their original place in the message. Files already missing when the reply completed cannot be recovered automatically.",
      },
      {
        id: "retry-conversation-images",
        title: "Retry an image without resending",
        description:
          "Retry requests fresh access to a failed image. Relative paths and registered worktrees resolve against the connected computer's workspace.",
        details:
          "Update iPhone and iPad separately to TestFlight 159 for the matching image and connection fixes.",
      },
    ],
  },
  {
    version: "1.0.6-remote.34",
    date: "Oct 26",
    features: [
      {
        id: "work-prose",
        title: "Clearer work narration",
        description:
          "Reasoning and tool summaries appear as readable text. Worked for keeps earlier narration quiet and final answers clear.",
        details:
          "Compacted legacy reasoning still opens its original updates in the existing detail view.",
      },
      {
        id: "concise-tool-details",
        title: "Quieter tool details",
        description:
          "Failed tools keep a compact status row with full output in details. Running background work uses a quieter icon, and text between tool calls keeps the normal reply tone.",
      },
    ],
  },
  {
    version: "1.0.6-remote.33",
    date: "Oct 26",
    features: [
      {
        id: "completed-background-work",
        title: "Keep completed background work in Worked for",
        description:
          "Finished commands return to the original Worked for disclosure after their follow-up succeeds. Both final answers stay visible, and completion details remain available by expanding the disclosure.",
        details:
          "Running, failed, stopped and uncertain work stays visible. Matching follows the original completion identity, even when task or turn IDs are reused.",
      },
      {
        id: "consistent-resumed-clock",
        title: "Keep the same clock as a response finishes",
        description:
          "When several background tasks finish before one reply, the live and settled timers start from the first completion. A stale turn timestamp cannot shorten the response or make its clock jump.",
      },
    ],
  },
  {
    version: "1.0.6-remote.32",
    date: "Oct 25",
    features: [
      {
        id: "blocked-thread-recovery",
        title: "Recover a blocked Claude conversation",
        description:
          "Blocked conversations keep Stop available even when the visible turn is idle. Stop the retained runtime, then use Unblock to recover the conversation.",
        details:
          "A requested stop is not treated as confirmed cleanup. Recovery preserves uncertain messages and refuses to replay them automatically. Matching phone controls require TestFlight build 156 or newer.",
      },
      {
        id: "stale-followup-ownership",
        title: "Keep delayed follow-ups with their original turn",
        description:
          "A follow-up that finishes preparing after its turn has ended cannot reach a newer turn. A delayed preparation error cannot mark the replacement turn as failed.",
      },
      {
        id: "claude-error-results",
        title: "Keep failed Claude responses marked as failed",
        description:
          "Claude results that report a provider error no longer appear successfully completed.",
      },
      {
        id: "retained-stop-ownership",
        title: "Keep recovery attached to the right runtime",
        description:
          "Stop retries retain their original target. Recovery checks runtime ownership and background work before clearing an uncertain delivery, including after a server restart.",
        details:
          "A stalled Claude session no longer shows a failed Stop after the app has confirmed it closed. Failed or unconfirmed cleanup still shows an error.",
      },
    ],
  },
  archivedRelease("1.0.9"),
  {
    version: "1.0.6-remote.31",
    date: "Oct 25",
    features: [
      {
        id: "isolated-opencode-sign-in",
        title: "Keep OpenCode sign-in in its own runtime",
        description:
          "OpenCode sign-in uses its isolated provider runtime, and models can be discovered before a session has warmed up.",
      },
      {
        id: "project-logo-glyphs",
        title: "Recognize projects by their logos",
        description:
          "Project logos replace the folder glyph when available. Your chosen emoji, icon and color keep priority. The disclosure arrow stays beside the project name.",
      },
      {
        id: "hub-worker-menu-guards",
        title: "Keep Hub workers in their Hub",
        description:
          "Hub worker menus hide Snooze and Hub actions, including workers in linked repositories. These actions wait for Hub membership to load.",
      },
      {
        id: "compressed-migration-backups",
        title: "Keep migration backups compressed",
        description:
          "New pre-migration database snapshots are compressed. Restore still accepts existing uncompressed backups, under the same five-backup retention limit.",
        details:
          "The snapshot and compressed output temporarily coexist during creation, so the free-space estimate accounts for both.",
      },
      {
        id: "macos-minimum-alignment",
        title: "Keep Mac installer and update requirements aligned",
        description:
          "Mac installers and updates now declare the same minimum: macOS 13 Ventura, matching the bundled tools.",
      },
    ],
  },
  {
    version: "1.0.6-remote.30",
    date: "Oct 25",
    features: [
      {
        id: "predictable-stop",
        title: "Stop stays with the turn you stopped",
        description:
          "Repeating Stop after a turn finishes leaves the session alone. A delayed interrupt cannot stop a newer turn or report uncertain cleanup as success.",
      },
      {
        id: "one-command-progress-row",
        title: "Follow long commands in one progress row",
        description:
          "Codex command and Claude Bash progress update their existing row instead of adding repeated entries. Provider errors show the readable reason without stack traces.",
      },
      {
        id: "visible-goal-requests",
        title: "Keep goal requests in the conversation",
        description:
          "A new /goal appears in the transcript and keeps its full request through retries. Compatible mobile clients can start the visible request and goal together.",
        details:
          "Stop and pause halt goal continuation. The companion iPhone and iPad build 155 is available separately through TestFlight.",
      },
    ],
  },
  {
    version: "1.0.6-remote.29",
    date: "Oct 23",
    features: [
      {
        id: "workspace-actions",
        title: "Keep workspace actions close",
        description:
          "The + after the chat tabs creates a chat in the current workspace. Environment adds shared controls to create and edit project actions, with grouped header actions.",
      },
      {
        id: "parallel-agent-state",
        title: "Follow parallel work without stale tasks",
        description:
          "Running subagents appear above the composer. Devin background tasks keep their identity through replay, Claude child chats show their resolved model, and orphaned work settles.",
        details:
          "Stopped Pi and Antigravity sessions use the normal next-turn recovery path. Remote updates refuse to restart when provider cleanup is unconfirmed or its retained state cannot be checked. Unanswered foreground Computer Use prompts report cancellation.",
      },
      {
        id: "hub-original-requests",
        title: "Keep Hub requests and follow-ups together",
        description:
          "Delegated work retains the original request and attachment references, with distinct coordinator and worker context and stable task identities.",
        details:
          "Ordinary follow-ups queue without interrupting. Immediate corrections can still steer, and Hub settings remain saveable after pause or resume.",
      },
      {
        id: "captured-live-diffs",
        title: "Inspect captured changes while a turn runs",
        description:
          "Live diffs use captured file snapshots and complete Codex cumulative patches, keeping their exact baseline, revision and Ignore whitespace setting across reconnects.",
      },
      {
        id: "workspace-navigation-focus",
        title: "Keep your place and keyboard focus",
        description:
          "Activity grouping survives reloads. Done and Archive stay within the active Space, and new chats use the current sidebar target and workspace defaults.",
        details:
          "Window activation and terminal updates preserve your selected control and typed input. Cmd/Ctrl+W closes the focused chat tab or terminal before the window; closing a chat tab leaves its agent running.",
      },
      {
        id: "hyprland-window-identity",
        title: "Hyprland translucency and separate Linux app artwork",
        description:
          "Hyprland uses compositor blur when it is confirmed enabled. Linux artwork is registered per app flavor, and connected panes retain the controlling window's styling.",
      },
      {
        id: "continuous-landing-pattern",
        title: "A continuous empty-chat background",
        description:
          "The ASCII pattern continues beneath the composer, which keeps its own surface. Reduced-motion and pause-when-hidden behavior stay in place.",
      },
      {
        id: "native-companion-153",
        title: "Companion build 153, prepared separately",
        description:
          "The iPhone and iPad update keeps background-task replay, terminal states, command timing and Stop availability consistent.",
        details:
          "TestFlight upload and tester availability are verified separately. Updating the desktop does not install the mobile build.",
      },
    ],
  },
  archivedRelease("1.0.8"),
  {
    version: "1.0.6-remote.28",
    date: "Oct 23",
    features: [
      {
        id: "embedded-code-editor",
        title: "Edit and inspect code inside Synara",
        description:
          "The embedded Code OSS editor brings quick fixes, peek, inlay hints, problems and configurable shortcuts to file and diff editing.",
        details:
          "JavaScript debugging is available to the execution computer's owner session. Paired clients do not gain debugger access.",
      },
      {
        id: "windows-code-intelligence",
        title: "Reliable code intelligence on Windows",
        description:
          "The packaged editor finds its TypeScript libraries even when Windows uses a short folder alias, while keeping workspace file access restricted.",
      },
      {
        id: "provider-handoff-recovery",
        title: "Keep context through provider switches",
        description:
          "Send, Continue task and Implement use the same Hand off flow. Queued messages follow the thread's current provider, and Codex restores context when native resume needs a fresh session.",
        details:
          "Switches that would silently stop background work are refused. Recovery limitations remain visible when earlier context cannot be included.",
      },
      {
        id: "codex-runtime-feedback",
        title: "Keep Codex discovery and warnings reliable",
        description:
          "Large plugin catalogs load through a separate metadata process. Actionable runtime warnings remain visible alongside the conversation.",
      },
      {
        id: "terminal-background-task-settlement",
        title: "Keep finished background tasks settled",
        description:
          "Late Claude progress and status updates no longer mark a finished background task as running again. Genuine task restarts still work.",
      },
      {
        id: "workspace-and-safari-access",
        title: "More dependable diffs and Safari setup",
        description:
          "Working-tree diffs load beside nested repositories, and Safari login setup recognizes Full Disk Access that you have already granted.",
      },
      {
        id: "native-companion-152",
        title: "Companion build 152, prepared separately",
        description:
          "The iPhone and iPad update includes follow-ups during background work, host-owned compaction state, custom models from the execution computer and thread-level Codex warnings.",
        details:
          "TestFlight upload and tester availability are verified separately. Updating the desktop does not install the mobile build.",
      },
    ],
  },
  {
    version: "1.0.6-remote.26",
    date: "Oct 18",
    features: [
      {
        id: "packaged-claude-import",
        title: "Import Claude conversations reliably",
        description:
          "The packaged app reads Claude history without opening another Synara window or failing with an empty JSON response.",
      },
      {
        id: "retired-mcp-credential-recovery",
        title: "Recover Codex tool access between turns",
        description:
          "A session renews retired per-turn MCP write access before the next turn, while old credentials stay blocked.",
      },
      {
        id: "hub-non-git-completion",
        title: "Finish Hub work outside Git projects",
        description:
          "Completed Hub workers settle correctly even when their workspace has no Git checkpoint.",
      },
      {
        id: "bounded-sqlite-reclamation",
        title: "Reclaim space from deleted data",
        description:
          "SQLite reclaims freed pages in bounded passes, with guarded maintenance for older databases after closing.",
      },
      {
        id: "owned-simulator-idle-cleanup",
        title: "Release idle agent simulators",
        description:
          "Simulators booted by an agent close after their work settles. Devices you started and active work stay running.",
      },
    ],
  },
  {
    version: "1.0.6-remote.25",
    date: "Oct 18",
    features: [
      {
        id: "recap-read-recovery",
        title: "Recap recovers from temporary errors",
        description:
          "Inbox retries a temporary read failure automatically, so your day recap can load without pressing Try again.",
        details:
          "Retries use a bounded delay. If the computer reports a permanent error or needs an update, the error remains available for you to act on.",
      },
    ],
  },
  {
    version: "1.0.6-remote.24",
    date: "Oct 18",
    features: [
      {
        id: "remote-session-recovery",
        title: "Recover connections without losing pairing",
        description:
          "Temporary account-service interruptions and expired sessions reconnect using your existing device approval. Actual revocations still require pairing again.",
      },
      {
        id: "larger-remote-history",
        title: "Open larger remote conversations",
        description:
          "Large remote conversation histories stream through both connection bridges with bounded memory and backpressure, instead of dropping at the former message-size limit.",
      },
      {
        id: "claude-published-change-refresh",
        title: "Claude publication updates",
        description:
          "Claude's published-change notifications refresh repository and pull-request information without an unhandled runtime warning.",
      },
    ],
  },
  {
    version: "1.0.6-remote.21",
    date: "Oct 18",
    features: [
      {
        id: "pending-update-refresh",
        title: "Prepare the latest update",
        description:
          "A downloaded update no longer stops periodic checks. A newer Remote release replaces the pending download before you restart.",
        details:
          "Automatic checks keep their four-hour cadence. You can check manually to discover a release sooner. macOS reports when a failed install handoff needs a relaunch before retrying.",
      },
      {
        id: "phone-controlled-mac-updates",
        title: "Update your Remote Mac from iPhone or iPad",
        description:
          "With companion build 143, open Computers to check, download and explicitly confirm Restart & Install on a packaged Remote Mac. The Mac refuses to restart while chats, tasks or pending requests still need it.",
      },
      {
        id: "native-companion-143",
        title: "Companion build 143",
        description:
          "The separate iPhone and iPad update fixes answers to multiple questions, adds background command output and Stop, and stabilizes the Git toolbar. History stays visible during streaming, and sending uses your latest keyboard edits.",
        details:
          "Build 143 also restores sent-photo thumbnails and lets you swipe down to close an unzoomed image. Install the mobile build to get these native changes.",
      },
      {
        id: "ordinary-completion-alerts",
        title: "Completion alerts on iPhone and iPad",
        description:
          "Companion build 143 adds ordinary completion alerts alongside Live Activities. This requires the separate account API update; the desktop updater does not change your pairing or database.",
      },
    ],
  },
  {
    version: "1.0.6-remote.20",
    date: "Oct 17",
    features: [
      {
        id: "phone-chat-transfers",
        title: "Attachments and voice in chats started on your phone",
        description:
          "Remote accepts the thread IDs created by iPhone and iPad when sending attachments or voice audio and exporting conversations. Update the execution computer and install TestFlight 141 on your phone or tablet.",
      },
    ],
  },
  {
    version: "1.0.6-remote.19",
    date: "Oct 17",
    features: [
      {
        id: "long-turn-work",
        title: "Less repeated work during long turns",
        description:
          "Long conversations avoid duplicate transcript storage, repeated repository refreshes and unnecessary Markdown updates while keeping your conversation and live activity available.",
      },
      {
        id: "provider-session-recovery",
        title: "More reliable provider recovery",
        description:
          "Devin and Grok keep model switches after reloading. OpenCode recovers stopped sessions, and replaying an edited message keeps a workspace recovery snapshot first.",
      },
      {
        id: "connector-and-launch-recovery",
        title: "Smoother connector retries and agent startup",
        description:
          "Connector retries use renewed credentials correctly. Windows process cleanup is more reliable, and missing project folders produce a clear startup error.",
      },
    ],
  },
  {
    version: "1.0.6-remote.18",
    date: "Oct 17",
    features: [
      {
        id: "remote-usage-sharing",
        title: "Help improve Remote",
        description:
          "Remote now shares limited usage and technical diagnostics by default. Turn it off in Settings → Privacy → Share usage and diagnostics. An existing off choice is preserved.",
      },
      {
        id: "remote-technical-diagnostics",
        title: "Technical reports without your conversation text",
        description:
          "Reports use fixed categories, numeric error locations and bounded usage counts. Prompts, files, custom model names and raw crash memory stay out of Remote analytics.",
      },
    ],
  },
  {
    version: "1.0.6-remote.17",
    date: "Oct 17",
    features: [
      {
        id: "claude-default-effort-selection",
        title: "Keep your Claude effort selection",
        description:
          "Claude's effort picker now keeps High selected when it is the model's default, including when connecting to an older host. Other explicit effort choices are preserved.",
      },
    ],
  },
  {
    version: "1.0.6-remote.16",
    date: "Oct 17",
    features: [
      {
        id: "remote-trust-through-transient-failures",
        title: "Keep paired devices through temporary failures",
        description:
          "Temporary account errors and delayed host proofs no longer forget your devices. Remote retries automatically and pauses access safely when it cannot verify the account.",
      },
      {
        id: "remote-proof-under-worker-load",
        title: "More reliable remote authorization",
        description:
          "Fresh host proofs and additional backend worker capacity reduce interruptions when file access or system permission prompts delay background work.",
      },
    ],
  },
  {
    version: "1.0.6-remote.15",
    date: "Oct 17",
    features: [
      {
        id: "recover-remote-enrollment",
        title: "Recover remote access without forgetting devices",
        description:
          "Temporary beta-enrollment refusals now pause access and retry automatically. Existing pairings stay intact; a device already revoked by an older build still needs to be paired again.",
      },
      {
        id: "remote-home-recovery",
        title: "Open your connected computer reliably",
        description:
          "Fixed a crash when opening a connected computer with existing chats from its home screen.",
      },
      {
        id: "codex-runtime-recovery",
        title: "Keep live Codex work attached",
        description:
          "Runtime recovery preserves live turns and settles provider handoffs without replaying work. Internal moderation events stay out of chat activity.",
      },
      {
        id: "github-production-sign-in",
        title: "Sign in with GitHub",
        description:
          "Use GitHub through Synara's production sign-in service, with public profile and read-only email access. Repository permissions are not requested.",
      },
    ],
  },
  {
    version: "1.0.6-remote.14",
    date: "Oct 16",
    features: [
      {
        id: "hosted-sign-in",
        title: "Sign in on a fresh install",
        description:
          "Remote now reaches its hosted account service automatically, fixing sign-in errors on freshly installed apps. Existing account sessions and local chats are preserved.",
      },
      {
        id: "ready-to-sign-in",
        title: "Your account without extra setup",
        description:
          "Use Google, Apple or email to sign in. Profile and usage sync work in Remote without shell configuration; product analytics remain a separate opt-in.",
      },
      {
        id: "windows-linux-remote",
        title: "Remote for Windows and Linux",
        description:
          "Windows x64 and Linux x64 join Mac Apple Silicon with separate Remote installers, app data and update feeds. Windows installers are unsigned and may show a system warning.",
      },
    ],
  },
  {
    version: "1.0.6-remote.13",
    date: "Oct 16",
    features: [
      {
        id: "renewable-vercel-login",
        title: "Renew your Vercel connection",
        description:
          "Vercel sign-in now requests access that can renew automatically. Reconnect an existing Vercel connector once after updating, then choose the projects it may access on Vercel's consent page.",
      },
    ],
  },
  {
    version: "1.0.6-remote.12",
    date: "Oct 16",
    features: [
      {
        id: "paired-connector-discovery",
        title: "Mention connectors from your phone or iPad",
        description:
          "Use @ in a supported chat to find services connected on the computer running it. Connector sign-in and management stay on that computer.",
      },
    ],
  },
  {
    version: "1.0.6-remote.11",
    date: "Oct 16",
    features: [
      {
        id: "remote-chat-hover-cards",
        title: "Preview chats on your other computer",
        description:
          "Hover cards now open correctly for remote chats in Activity, Projects, Pinned and Chats, using the same preview as local conversations.",
      },
    ],
  },
  {
    version: "1.0.6-remote.10",
    date: "Oct 16",
    features: [
      {
        id: "consistent-remote-activity",
        title: "Consistent local and remote Activity rows",
        description:
          "Chats on another computer show the same hover cards as local chats. Status indicators align with the row and the remote globe keeps its place when actions appear.",
      },
      {
        id: "continuous-ascii-background",
        title: "A continuous empty-chat background",
        description:
          "The ASCII pattern continues beneath the composer, which keeps its own surface. Reduced motion and pause-when-hidden behavior stay in place.",
      },
    ],
  },
  {
    version: "1.0.6-remote.9",
    date: "Oct 16",
    features: [
      {
        id: "remote-thread-recap",
        title: "Follow chats created on another computer",
        description:
          "The created-thread card appears in the original conversation and opens the new chat in its computer's connected workspace.",
      },
      {
        id: "clear-priority",
        title: "Clear read chats from Priority",
        description:
          "Use the eraser beside Priority to clear chats you have already read. Remote Activity rows keep project and branch metadata compact.",
      },
    ],
  },
  {
    version: "1.0.6-remote.8",
    date: "Oct 16",
    features: [
      {
        id: "remote-workspace-recovery",
        title: "Open your other computer",
        description:
          "Connected computers now open their workspace in the packaged app, including recovery after a reload.",
      },
      {
        id: "claude-native-controls",
        title: "Claude controls match your CLI",
        description:
          "Effort choices follow the installed Claude CLI. The extra Default choice is removed, including from older cached catalogs.",
      },
    ],
  },
  {
    version: "1.0.7",
    date: "Oct 17",
    features: [
      {
        id: "long-turn-resources",
        title: "Lighter long-running agent work",
        description:
          "Long turns do less repeated Git, history and usage work, while streaming updates refresh only the rows that changed.",
        details:
          "Settled Markdown blocks are reused while the answer grows. Claude retains turn identifiers instead of every SDK message body. Usage reads reuse unchanged files and parse appended records; full conversation history remains available.",
      },
      {
        id: "live-changes",
        title: "Smoother live workspace updates",
        description:
          "Bursts of file edits share live diff captures, reducing repeated repository scans.",
        details:
          "The live files-changed count updates at most about every three seconds during edit bursts, with a final trailing capture. Read-only tools avoid unnecessary Git refreshes; PR status refreshes at turn end, branch changes, focus and regular polls.",
      },
      {
        id: "model-switches",
        title: "Devin and Grok model switches take effect",
        description:
          "Switching models, Devin Fast mode or Grok reasoning effort no longer silently reloads an incompatible native session.",
        details:
          "When the previous session cannot retain the requested configuration, Synara starts a fresh session with conversation context. Droid reuses its native conversation without adding a duplicate transcript after a successful reload.",
      },
      {
        id: "workspace-recovery",
        title: "Keep a recovery snapshot before editing a message",
        description:
          "Message edits that restore an earlier workspace retain a Git recovery snapshot before rolling back the provider conversation.",
        details:
          "The snapshot remains available after success or a later failure. If it cannot be captured, the edit is refused before rollback. This protects checkpointed Git workspaces; it does not guarantee every ignored or external file is captured.",
      },
      {
        id: "opencode-recovery",
        title: "Recover stopped OpenCode sessions",
        description:
          "A session whose stop already began is treated as inactive so the next turn can resume or start through normal recovery.",
        details:
          "Windows prepares its bounded process observer before starting an owned OpenCode runtime, then reads fresh teardown evidence. Cleanup still requires process identity and exit proof.",
      },
      {
        id: "desktop-and-startup",
        title: "Less background work and clearer startup errors",
        description:
          "Desktop browser diagnostics and frame capture settle when unused, and moved project folders report a missing working directory.",
        details:
          "Cookie restoration creates a temporary browser view only when needed. Browser console domains sleep after 60 seconds without automation and reactivate on acquisition; captured history and network tracking remain. Beta connectors reuse a valid rotated token on retry and report unsuccessful OpenCode tool installation. Connectors remain Beta-only.",
      },
    ],
  },
  archivedRelease("1.0.6"),
  archivedRelease("1.0.6-beta.1"),
  archivedRelease("1.0.5"),
  archivedRelease("1.0.4"),
  archivedRelease("1.0.3"),
  archivedRelease("1.0.2"),
  archivedRelease("1.0.2-beta.1"),
  {
    version: "1.0.1",
    date: "Oct 8",
    features: [
      {
        id: "opencode-v2",
        title: "OpenCode v2",
        description:
          "Connect the new OpenCode v2 runtime while retaining support for existing v1 servers.",
        details:
          "Synara detects the server API before sending work and uses the v2 client for models, agents, sessions, streaming, approvals, attachments, forks, rollback and compaction. Keep your OpenCode account and data when migrating. Standard questions appear in Synara; complex forms must be completed in OpenCode. Task-scoped MCP readiness is checked after registration.",
      },
      {
        id: "multiple-projects",
        title: "Multiple folders in one project",
        description:
          "Bring a frontend, API and shared package together under one project and let the agent work across them.",
        details:
          "Choose Source folders when creating a project, mark one as Primary and remove folders you do not need. Multi-folder chats currently require Local mode and Codex or Claude. The folder set is fixed at creation; Git actions, checkpoints and file undo cover the primary folder only. Review and recover extra-folder edits separately.",
      },
      {
        id: "tasks-stable",
        title: "Tasks comes to Stable",
        description:
          "Keep to-dos in one list, plan your day in Inbox and hand a task to an agent when you are ready.",
        details:
          "Edit notes, due dates, priority and project, then choose a provider, model, effort and a new or existing chat. Task cards show activity, questions, approvals and the reply to review. The List / Kanban switch keeps the board accessible, and a one-time navigation tip introduces Tasks. Older servers without Tasks fall back to Kanban. Hubs remain Beta-only.",
      },
      {
        id: "workspace-search",
        title: "Find more with workspace search",
        description:
          "Find conversations by their saved message text and use the palette to navigate or open settings.",
        details:
          "Search reaches persisted messages beyond recently opened chats. File results resolve safely in the active workspace, including registered dot-folder projects. Workspace search can be remapped; shortcuts update without restarting and respect focused terminals.",
      },
      {
        id: "chat-actions",
        title: "Faster chat actions",
        description:
          "Archive, snooze or mark the active chat unread with configurable shortcuts, and undo marking a chat done.",
        details:
          "Thread hovers preview unsent drafts and show current effort and Fast status. Mark all read includes chats returned from snooze. New threads created from older drafts receive their creation time instead of the draft’s old timestamp.",
      },
      {
        id: "answered-questions",
        title: "Keep answered questions in view",
        description:
          "Review the agent’s questions and your answers directly in the conversation after responding.",
        details:
          "Press Enter to submit async answers. Stale provider questions settle durably so they do not keep chats waiting. Queued follow-ups explain their available actions, and a Claude tip explains model changes and provider handoffs during active work.",
      },
      {
        id: "failure-details",
        title: "Understand interrupted work",
        description:
          "Open and copy thread error details, with failed-turn feedback preserved after recovery.",
        details:
          "Reconnecting and busy waits use clearer shared status messages. Server stalls are monitored, buffering stays enabled during turns longer than an hour, and uncertain side effects are not silently replayed as successes.",
      },
      {
        id: "account-rings",
        title: "Choose accounts for usage rings",
        description: "Pick the individual provider accounts shown in your sidebar usage rings.",
        details:
          "Saved account-ring choices survive temporarily disabling an account. Disabled providers disappear from selectable surfaces; existing conversations remain readable. Provider sign-in actions open the appropriate settings, and OMP’s internal roles stay out of the model picker.",
      },
      {
        id: "keep-awake",
        title: "Keep macOS awake during agent work",
        description:
          "Choose whether to keep your Mac awake during agent work, all the time, or let it sleep normally.",
        details:
          "Settings → System → Keep computer awake offers On, Agent and Off, defaulting to Off. Agent mode releases its assertion when work settles, its owner exits or the thread is deleted; On mode lasts while the server runs. This macOS feature does not promise uninterrupted work with the lid closed.",
      },
      {
        id: "files-and-tabs",
        title: "Keep your place in files and tabs",
        description:
          "File tabs remember scroll positions, the dock Explorer keeps its open file across chat switches, and horizontal tabs scroll with the mouse wheel.",
        details:
          "Markdown file previews render sanitized HTML, assistant line breaks display correctly, and Markdown follows the selected typography. Project actions open in right-side terminals; independent right-dock terminal tabs are restored.",
      },
      {
        id: "git-workflow",
        title: "Clearer Git and Kanban actions",
        description:
          "Move Kanban cards from their context menu and use the full commit-and-push row to open Git actions.",
        details:
          "Git dialogs expose their submit shortcuts. Branch creation avoids namespace conflicts, and checkpoint scheduling reserves capacity for reads and checkpoint work so unrelated workspaces can advance.",
      },
      {
        id: "synara-appearance",
        title: "Synara is the default theme",
        description:
          "New installations start with the complete Synara theme, including the matching controls and workspace styling.",
        details:
          "Sidebar text stays sharp after display changes, metadata glyphs align consistently, and the chat header remains draggable. Embedded browser pages retain an opaque backdrop and remain visible behind toolbar overlays.",
      },
      {
        id: "runtime-reliability",
        title: "Smoother streaming and recovery",
        description:
          "Reduce idle chat repaints, reopen flicker and repeated provider work while keeping cancellation and recovery predictable.",
        details:
          "Codex reuses its app-server between completed turns. Independent sessions and workspaces no longer share avoidable delivery bottlenecks; replaceable progress is coalesced. Transcript follow survives turn updates, detached readers keep their place, and Pi assistant messages split at message_end.",
      },
      {
        id: "provider-reliability",
        title: "More reliable provider setup",
        description:
          "Provider discovery checks executable candidates and uses the selected account’s environment.",
        details:
          "Claude accounts remain isolated without breaking macOS Keychain, idle Claude sessions stop without waiting for the SDK stream, and Computer-off restarts wait for background work. Codex continuation imports retain verified generation, managed MCP names avoid collisions, and provider usage works with compatible fake-IP DNS responses. Health probes do not auto-update Antigravity.",
      },
      {
        id: "desktop-and-startup",
        title: "More predictable startup and shutdown",
        description:
          "Startup announcements appear one at a time, application bundles reveal in Finder, and signal-driven shutdown skips the interactive quit confirmation.",
        details:
          "Keybindings load and watch at startup, with recovery after transient filesystem failures. Skills read YAML frontmatter correctly. Beta upload diagnostics and writable-failure handling are hardened with privacy redaction; Stable does not send Beta diagnostics.",
      },
    ],
  },
  {
    version: "1.0.0",
    date: "Oct 5",
    features: [
      {
        id: "terminal-pane",
        title: "One terminal pane per chat",
        description:
          "Use a single terminal in the main workspace or right dock, with no nested terminal tabs, groups, splits or bottom drawer.",
        details:
          "Opening it again focuses the existing session. Project actions reuse an idle terminal; busy or unverifiable sessions are protected. Upgrading keeps the last active session and retires old nested sessions only after an idle check. Failed closes leave the terminal usable.",
      },
      {
        id: "omp-stable",
        title: "Oh My Pi comes to Stable",
        description:
          "Use Oh My Pi alongside the other supported coding providers in the Stable app.",
        details:
          "Configure the OMP executable and account, sign in from provider settings, and choose models and thinking levels advertised by its runtime.",
      },
      {
        id: "inbox",
        title: "Inbox: today’s work in one place",
        description:
          "See running work, chats needing attention, review requests and a daily activity recap together in Stable.",
        details:
          "Recaps use recorded local activity and provider-attributed usage; missing token data is not invented. The separate Tasks to-do list and its Inbox task cards remain Beta-only.",
      },
      {
        id: "accounts",
        title: "Multiple accounts, clearly separated",
        description:
          "Name and configure several accounts for the same provider, then choose their models from separate account tabs.",
        details:
          "Provider account identity follows supported sessions, favorites, imports, forks and handoffs. Account-specific executable paths and environments keep the selected runtime and credentials together.",
      },
      {
        id: "signin",
        title: "Sign in from provider settings",
        description:
          "Open the provider’s native sign-in flow in a managed terminal using the selected account’s environment.",
        details:
          "Check authentication before starting work. Pi and Oh My Pi offer their native login choices; external OpenCode servers must be authenticated on that server. Closing sign-in stops its terminal; credentials already saved by the provider remain.",
      },
      {
        id: "account-usage",
        title: "Usage for each account",
        description:
          "Inspect usage for the active provider’s enabled accounts separately, and choose which provider rings appear in the rail.",
        details:
          "Expandable details keep the compact view readable. Codex credits are shown as a count, not a dollar amount; missing account telemetry is not replaced with another account’s figures.",
      },
      {
        id: "same-thread-handoff",
        title: "Change providers in the same conversation",
        description:
          "Use the model picker to hand work to another supported provider while keeping the same chat and workspace context.",
        details:
          "A divider marks the handoff. Available targets respect account availability, and a failed transition is not reported as successful. Separate-thread handoff remains available.",
      },
      {
        id: "rail",
        title: "A new workspace rail",
        description:
          "Reach chats, projects and tools from a compact rail with independently customizable destinations.",
        details:
          "Show, hide and reorder rail items; Customize also works on narrow screens. The update action shows download progress, and project icons make recent work easier to recognize.",
      },
      {
        id: "chat-tabs",
        title: "Keep open chats within reach",
        description:
          "Move between open-chat tabs with provider icons, running indicators, context menus and keyboard navigation.",
        details:
          "Tabs remain scrollable while chats stream. Unsent new-chat drafts stay out of the strip. Use Cmd+Ctrl+Left/Right on macOS, or Ctrl+PageUp/PageDown on other platforms outside terminal focus. Small vertical trackpad movements no longer reorder tabs.",
      },
      {
        id: "glass",
        title: "Make the workspace yours",
        description:
          "Choose full-window or sidebar-only translucency, adjust blur and opacity, and customize project names, icons and colors.",
        details:
          "Supported desktop materials extend through editors, panes, menus and dialogs. The new appearance default uses full-window glass, blur 64 and 90% opacity. Native glass availability depends on platform.",
      },
      {
        id: "review",
        title: "Code review, issues and agents together",
        description:
          "Browse pull requests and issues in a redesigned list, inspect details, and discuss the item in a side chat.",
        details:
          "Remember filters and sorting, include merged PRs, preview images fullscreen, and send an item to an agent in the correct project and environment. GitHub links have configurable destinations and their own context menu.",
      },
      {
        id: "auto-fix",
        title: "Auto-fix CI",
        description:
          "Enable Auto-fix CI on an open pull request to ask its chat to address failing checks.",
        details:
          "This opt-in feature waits for active work, approvals and questions, respects chat permissions, and limits retries. Uncertain dispatch or lack of progress pauses the watcher with an explanation. It does not automatically merge.",
      },
      {
        id: "kanban",
        title: "A more actionable Kanban board",
        description:
          "Choose an Attention board with Draft, In Progress, Awaiting you and Done columns, or retain Classic.",
        details:
          "See failed, stuck, approval, input and review attention; reorder drafts and send work as a persistent goal. Agents gain eight scoped board tools for durable chat cards. These tools do not expose unsent local drafts or manipulate Tasks to-do records.",
      },
      {
        id: "goals",
        title: "Send work as a goal",
        description:
          "Start a Kanban task as a persistent goal or set a goal on an existing chat card.",
        details:
          "Long goals are delivered through managed file references instead of being silently truncated. Shared send ownership preserves account choice, attachments and edits when work is dispatched.",
      },
      {
        id: "snooze",
        title: "Snooze a chat until you need it",
        description:
          "Hide a chat from ordinary activity until a preset or custom reminder time, then bring it back automatically.",
        details:
          "Choose 30 minutes, one hour, two hours, tomorrow at 9am or a custom time. Reminders persist across restart; Return now cancels the snooze. Running work continues. Snoozed chats are excluded from inactivity cleanup and are marked seen when opened after returning.",
      },
      {
        id: "splits",
        title: "Smoother split-pane work",
        description:
          "Resize panes continuously, close each pane directly, and spot the focused composer at a glance.",
        details:
          "Chats stay mounted across single/split transitions and rearrangements, preserving the split tree, focus and conversation state. Closing a split keeps the surviving chat; closing the last open tab returns to the unsent draft.",
      },
      {
        id: "sidechats",
        title: "Side chats that keep their context",
        description:
          "Side chats inherit the primary workspace, and GitHub discussions stay discoverable across checkouts.",
        details:
          "Choose an inactivity expiry of one hour, 24 hours or never. Idle expired side chats become read-only and release their provider session. Cmd+Option+S toggles Side chat on macOS.",
      },
      {
        id: "shortcuts",
        title: "Edit shortcuts individually",
        description:
          "Record and edit shortcuts in a searchable command list with conflict handling.",
        details:
          "Shift+Tab cycles the selected model’s supported reasoning effort. Thread menus group related handoff, fork and copy actions into compact submenus.",
      },
      {
        id: "dictation",
        title: "Dictation that fits the conversation",
        description:
          "Use Enter to stop/transcribe or stop/send, and dictate while an agent is working.",
        details:
          "Capture waits for real microphone audio before proceeding. ChatGPT login detection accepts Codex plain-text status; invalid transcription responses produce a useful error.",
      },
      {
        id: "audio-trail",
        title: "Let the message trail follow sound",
        description:
          "On supported macOS desktops, animate the trail from system audio, a selected microphone, or both.",
        details:
          "The opt-in feature uses loudness levels rather than recording audio. System-audio levels require macOS 14.2+; microphone access requires permission. Choose a built-in microphone while using Bluetooth headphones; an unavailable selected device does not silently switch to another input.",
      },
      {
        id: "transcript",
        title: "Clearer long-running conversations",
        description:
          "Keep background subagent replies visible and wait for all workers before showing completion.",
        details:
          "Choose whether finished turns fold and whether sending anchors the new message at the top. Wide code blocks scroll horizontally without widening the transcript. Full error, approval, progress and warning details remain available. Clearer thinking and startup icons distinguish activity states. Message navigation stays clear of the text, and batched updates no longer leave overlapping rows.",
      },
      {
        id: "claude",
        title: "More useful Claude progress",
        description:
          "See provider-supplied reasoning, tool summaries and execution status in the transcript.",
        details:
          "Native compaction waits for initialization; prompt-cache warnings avoid false expiry reports. Account-specific CLI paths are retained when Artifacts is enabled. Cache-recovery answers remain pending through slow compaction, with visible delivery status and retry after failure.",
      },
      {
        id: "catalogs",
        title: "Current models without disruptive refreshes",
        description:
          "Model catalogs refresh on demand for the account you are viewing while keeping usable choices visible.",
        details:
          "Interactive requests take priority, actionable failures offer retry, Claude catalog changes follow CLI updates, and OpenCode custom-provider models remain selectable.",
      },
      {
        id: "imports",
        title: "Better import recovery and history browsing",
        description:
          "Import conversations from supported Codex and Claude accounts with clearer diagnostics, bounded history pages and recovery for interrupted work.",
        details:
          "Original provider context remains in independent session copies. Earlier text loads on demand; historical tools, reasoning and attachments are not reconstructed as live messages. New ordinary chats skip imported-history requests.",
      },
      {
        id: "delivery",
        title: "Recover message delivery after disconnects",
        description:
          "Synara checks whether an interrupted send was accepted before deciding what happens next.",
        details:
          "Accepted commands are not blindly resent; rejected commands restore the draft. Delivery settlement requires a compatible server. HTTP fallback failures now settle and surface useful errors. Blocked provider delivery now includes the reason when a chat is quarantined, and its unblock action works reliably.",
      },
      {
        id: "providers",
        title: "More dependable provider sessions",
        description:
          "Recover Codex gateway sessions after watchdog aborts, support current Codex rewind, and retain OpenCode background work.",
        details:
          "Cursor and Droid avoid repeated OAuth prompts, cached Grok login is recognized, and desktop ACP tool proxies start in the correct runtime mode.",
      },
      {
        id: "responsive",
        title: "Less repeated rendering and fetching",
        description:
          "Streaming and typing avoid repeated shell, header and composer work; GitHub reads share a queue and rate-limit pause.",
        details:
          "These are targeted changes, not a universal speed or battery-life claim. PR preparation retains the intended environment and unrelated worktrees; Git failures identify the action that failed.",
      },
      {
        id: "everyday",
        title: "Small fixes throughout the workspace",
        description:
          "Keep unread chats unread across reloads, preserve drafts while browsing history, and remember Markdown preview per file.",
        details:
          "Browser tabs support middle-click close, address suggestions stay visible and navigation preserves composer focus. Unicode image downloads, deleted-file search results, profile dates, notification clicks and app-icon persistence are corrected. Sidebar hover flicker, native sidebar-toggle hit testing and overflowing side-panel content are fixed.",
      },
      {
        id: "windows",
        title: "Quieter Windows sessions",
        description:
          "Provider updates handle Windows PATH and stdin correctly, and process cleanup avoids flashing command windows.",
        details:
          "Capture fallback produces valid JSON. Release installers must pass the new Defender scan as well as packaging, provenance and startup checks; Windows installers remain unsigned under the version-scoped release policy.",
      },
      {
        id: "tour",
        title: "A tour of what changed",
        description:
          "A feature tour introduces the new workspace, provider accounts and review workflow.",
        details:
          "Synara 1.0.0 is a Stable release. Hubs and the Tasks to-do list remain exclusive to Synara Beta, with separate data and update feeds. Stable does not send Beta diagnostics.",
      },
      {
        id: "git-writing",
        title: "Choose how Git changes are written",
        description:
          "Use repository conventions, Conventional Commits or your own instructions for generated commit messages and pull requests.",
        details:
          "Set Source control writing style in Settings → Models & writing. The preference applies across projects and retains your custom instructions when switching styles.",
      },
      {
        id: "git-recovery",
        title: "Large Git actions survive reconnects",
        description:
          "Keep long pushes and other Git actions running while Synara reconnects, then resume their progress without launching them twice.",
        details:
          "Git transfer progress remains visible. Recovery requires the same running server; if the result is unavailable after a restart, Synara asks you to check the repository before retrying.",
      },
      {
        id: "desktop-close",
        title: "Clearer close and quit confirmation",
        description:
          "Confirm closing the desktop window or quitting Synara, with running work shown before you leave.",
        details:
          "Startup also recovers stale database lock directories that contain only Finder metadata; a live database owner is still protected.",
      },
    ],
  },
  {
    version: "1.0.0-beta.1",
    date: "Oct 4",
    features: [
      {
        id: "hubs",
        title: "Hubs: give larger work a team",
        description:
          "Bring a coordinator and worker agents together around shared instructions, linked projects and a versioned Library in Synara Beta.",
        details:
          "Delegate independent work, preserve the original request and attachments, follow durable work cards and checklists, and receive a combined completion summary. The queue supports 1–8 parallel workers (3 by default), with visible waiting, failure and recovery states. New repository work defaults to isolated worktrees; explicit environment choices are respected.",
      },
      {
        id: "tasks",
        title: "Tasks: a backlog you can hand to an agent",
        description:
          "Create to-dos with notes, priority, project and due date, then start work in a new or existing chat from the task card.",
        details:
          "Choose the Tasks list or Kanban. Follow running, needs-you, review and failed work beside the list. Saved ownership and reconnect reconciliation keep pending edits and uncertain delegation visible.",
      },
      {
        id: "inbox",
        title: "Inbox: today’s work in one place",
        description:
          "See today’s tasks, work needing attention, review requests and an activity recap together.",
        details:
          "Create a task due today, open its card, or return to the full backlog. Recaps use recorded local activity and provider-attributed usage; they do not invent missing token data.",
      },
      {
        id: "accounts",
        title: "Multiple accounts, clearly separated",
        description:
          "Name and configure several accounts for the same provider, then choose their models from separate account tabs.",
        details:
          "Provider account identity follows supported sessions, favorites, imports, forks and handoffs. Account-specific executable paths and environments keep the selected runtime and credentials together.",
      },
      {
        id: "signin",
        title: "Sign in from provider settings",
        description:
          "Open the provider’s native sign-in flow in a managed terminal using the selected account’s environment.",
        details:
          "Check authentication before starting work. Pi and Oh My Pi offer their native login choices; external OpenCode servers must be authenticated on that server. Closing sign-in stops its terminal; credentials already saved by the provider remain.",
      },
      {
        id: "account-usage",
        title: "Usage for each account",
        description:
          "Inspect usage for the active provider’s enabled accounts separately, and choose which provider rings appear in the rail.",
        details:
          "Expandable details keep the compact view readable. Codex credits are shown as a count, not a dollar amount; missing account telemetry is not replaced with another account’s figures.",
      },
      {
        id: "same-thread-handoff",
        title: "Change providers in the same conversation",
        description:
          "Use the model picker to hand work to another supported provider while keeping the same chat and workspace context.",
        details:
          "A divider marks the handoff. Available targets respect account availability, and a failed transition is not reported as successful. Separate-thread handoff remains available.",
      },
      {
        id: "rail",
        title: "A new workspace rail",
        description:
          "Reach chats, projects and tools from a compact rail with independently customizable destinations.",
        details:
          "Show, hide and reorder rail items; Customize also works on narrow screens. The update action shows download progress, and project icons make recent work easier to recognize.",
      },
      {
        id: "chat-tabs",
        title: "Keep open chats within reach",
        description:
          "Move between open-chat tabs with provider icons, running indicators, context menus and keyboard navigation.",
        details:
          "Tabs remain scrollable while chats stream. Unsent new-chat drafts stay out of the strip. Use Cmd+Ctrl+Left/Right on macOS, or Ctrl+PageUp/PageDown on other platforms outside terminal focus.",
      },
      {
        id: "glass",
        title: "Make the workspace yours",
        description:
          "Choose full-window or sidebar-only translucency, adjust blur and opacity, and customize project names, icons and colors.",
        details:
          "Supported desktop materials extend through editors, panes, menus and dialogs. The new appearance default uses full-window glass, blur 64 and 90% opacity. Native glass availability depends on platform.",
      },
      {
        id: "review",
        title: "Code review, issues and agents together",
        description:
          "Browse pull requests and issues in a redesigned list, inspect details, and discuss the item in a side chat.",
        details:
          "Remember filters and sorting, include merged PRs, preview images fullscreen, and send an item to an agent in the correct project and environment. GitHub links have configurable destinations and their own context menu.",
      },
      {
        id: "auto-fix",
        title: "Auto-fix CI",
        description:
          "Enable Auto-fix CI on an open pull request to ask its chat to address failing checks.",
        details:
          "This opt-in Beta feature waits for active work, approvals and questions, respects chat permissions, and limits retries. Uncertain dispatch or lack of progress pauses the watcher with an explanation. It does not automatically merge.",
      },
      {
        id: "kanban",
        title: "A more actionable Kanban board",
        description:
          "Choose an Attention board with Draft, In Progress, Awaiting you and Done columns, or retain Classic.",
        details:
          "See failed, stuck, approval, input and review attention; reorder drafts and send work as a persistent goal. Agents gain eight scoped board tools for durable chat cards. These tools do not expose unsent local drafts or manipulate Tasks to-do records.",
      },
      {
        id: "goals",
        title: "Send work as a goal",
        description:
          "Start a Kanban task as a persistent goal or set a goal on an existing chat card.",
        details:
          "Long goals are delivered through managed file references instead of being silently truncated. Shared send ownership preserves account choice, attachments and edits when work is dispatched.",
      },
      {
        id: "snooze",
        title: "Snooze a chat until you need it",
        description:
          "Hide a chat from ordinary activity until a preset or custom reminder time, then bring it back automatically.",
        details:
          "Choose 30 minutes, one hour, two hours, tomorrow at 9am or a custom time. Reminders persist across restart; Return now cancels the snooze. Running work continues.",
      },
      {
        id: "splits",
        title: "Smoother split-pane work",
        description:
          "Resize panes continuously, close each pane directly, and spot the focused composer at a glance.",
        details:
          "Chats stay mounted across single/split transitions and rearrangements, preserving the split tree, focus and conversation state.",
      },
      {
        id: "sidechats",
        title: "Side chats that keep their context",
        description:
          "Side chats inherit the primary workspace, and GitHub discussions stay discoverable across checkouts.",
        details:
          "Choose an inactivity expiry of one hour, 24 hours or never. Idle expired side chats become read-only and release their provider session. Cmd+Option+S toggles Side chat on macOS.",
      },
      {
        id: "shortcuts",
        title: "Edit shortcuts individually",
        description:
          "Record and edit shortcuts in a searchable command list with conflict handling.",
        details:
          "Shift+Tab cycles the selected model’s supported reasoning effort. Thread menus group related handoff, fork and copy actions into compact submenus.",
      },
      {
        id: "dictation",
        title: "Dictation that fits the conversation",
        description:
          "Use Enter to stop/transcribe or stop/send, and dictate while an agent is working.",
        details: "Capture waits for real microphone audio before proceeding.",
      },
      {
        id: "audio-trail",
        title: "Let the message trail follow sound",
        description:
          "On supported macOS desktops, animate the trail from system audio, a selected microphone, or both.",
        details:
          "The opt-in feature uses loudness levels rather than recording audio. System-audio levels require macOS 14.2+; microphone access requires permission. Choose a built-in microphone while using Bluetooth headphones; an unavailable selected device does not silently switch to another input.",
      },
      {
        id: "transcript",
        title: "Clearer long-running conversations",
        description:
          "Keep background subagent replies visible and wait for all workers before showing completion.",
        details:
          "Choose whether finished turns fold and whether sending anchors the new message at the top. Wide code blocks scroll horizontally without widening the transcript. Full error, approval, progress and warning details remain available.",
      },
      {
        id: "claude",
        title: "More useful Claude progress",
        description:
          "See provider-supplied reasoning, tool summaries and execution status in the transcript.",
        details:
          "Native compaction waits for initialization; prompt-cache warnings avoid false expiry reports. Account-specific CLI paths are retained when Artifacts is enabled.",
      },
      {
        id: "catalogs",
        title: "Current models without disruptive refreshes",
        description:
          "Model catalogs refresh on demand for the account you are viewing while keeping usable choices visible.",
        details:
          "Interactive requests take priority, actionable failures offer retry, Claude catalog changes follow CLI updates, and OpenCode custom-provider models remain selectable.",
      },
      {
        id: "imports",
        title: "Better import recovery and history browsing",
        description:
          "Import conversations from supported Codex and Claude accounts with clearer diagnostics, bounded history pages and recovery for interrupted work.",
        details:
          "Original provider context remains in independent session copies. Earlier text loads on demand; historical tools, reasoning and attachments are not reconstructed as live messages. New ordinary chats skip imported-history requests.",
      },
      {
        id: "delivery",
        title: "Recover message delivery after disconnects",
        description:
          "Synara checks whether an interrupted send was accepted before deciding what happens next.",
        details:
          "Accepted commands are not blindly resent; rejected commands restore the draft. Delivery settlement requires a compatible server. HTTP fallback failures now settle and surface useful errors.",
      },
      {
        id: "providers",
        title: "More dependable provider sessions",
        description:
          "Recover Codex gateway sessions after watchdog aborts, support current Codex rewind, and retain OpenCode background work.",
        details:
          "Cursor and Droid avoid repeated OAuth prompts, cached Grok login is recognized, and desktop ACP tool proxies start in the correct runtime mode.",
      },
      {
        id: "responsive",
        title: "Less repeated rendering and fetching",
        description:
          "Streaming and typing avoid repeated shell, header and composer work; GitHub reads share a queue and rate-limit pause.",
        details:
          "These are targeted changes, not a universal speed or battery-life claim. PR preparation retains the intended environment and unrelated worktrees; Git failures identify the action that failed.",
      },
      {
        id: "everyday",
        title: "Small fixes throughout the workspace",
        description:
          "Keep unread chats unread across reloads, preserve drafts while browsing history, and remember Markdown preview per file.",
        details:
          "Browser tabs support middle-click close, address suggestions stay visible and navigation preserves composer focus. Unicode image downloads, deleted-file search results, profile dates, notification clicks and app-icon persistence are corrected.",
      },
      {
        id: "windows",
        title: "Quieter Windows sessions",
        description:
          "Provider updates handle Windows PATH and stdin correctly, and process cleanup avoids flashing command windows.",
        details:
          "Capture fallback produces valid JSON. Release installers must pass the new Defender scan as well as packaging, provenance and startup checks; Windows installers remain unsigned under the version-scoped release policy.",
      },
      {
        id: "tour",
        title: "A tour of what changed",
        description:
          "A feature tour introduces the new workspace, accounts, review workflow and Beta Hubs.",
        details:
          "This release is Synara Beta only. Stable remains at 0.9.2 with its existing features and separate data and update feed.",
      },
    ],
  },
  {
    version: "0.9.2",
    date: "Sep 25",
    features: [
      {
        id: "synara-beta",
        title: "Meet Synara Beta",
        description:
          "Try upcoming features in a separate app alongside Synara. On macOS, open Settings → General to install Beta or copy your Stable data into it.",
        details:
          "Stable and Beta keep separate data and update feeds. Copying data goes from Stable to Beta only and replaces existing Beta data after confirmation. Beta shares crash reports and anonymous usage statistics; Stable does not send these diagnostics. Beta installers arrive with a separate prerelease.",
      },
      {
        id: "omp-beta",
        title: "Oh My Pi in Beta",
        description:
          "Synara Beta can connect to an installed Oh My Pi (OMP) runtime as a provider, with its discovered models and per-model thinking levels.",
        details:
          "Install and authenticate OMP separately, then select it in Beta provider settings. OMP is gated off in Stable for now; model availability depends on your OMP configuration and account.",
      },
      {
        id: "computer-approval",
        title: "Approve before Computer takes focus",
        description:
          "Computer asks on an approval card before bringing a Mac app to the foreground.",
      },
      {
        id: "session-recovery",
        title: "More dependable task recovery",
        description:
          "Restarted tasks settle interrupted turns, and completed worktrees are cleaned up more completely.",
      },
      {
        id: "small-fixes-092",
        title: "Everyday fixes",
        description:
          "Project import handles missing Windows paths and blank provider paths; fresh installs detect existing agents more accurately, and the update button stays active while installation starts.",
      },
    ],
  },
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
          "The configuration has been removed. Synara no longer sends remote product analytics. The events did not include prompts, source code, filenames, or file contents. We're sorry this wasn't caught earlier",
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
      archivedFeature("cursor-launch-fallbacks"),
      archivedFeature("muxy-open-in"),
      archivedFeature("live-message-trail"),
      archivedFeature("clipboard-image-sharing"),
      archivedFeature("claude-credential-keepalive"),
      {
        id: "model-and-sidebar-polish",
        title: "Models, command rows, and status icons got a polish pass",
        description:
          "Sonnet 5 variants, sidebar status icons, branded command rows, chat bubble padding, and tool labels were tightened for a more readable daily workspace.",
        details:
          "The release adds Sonnet 5 model variant metadata, refines sidebar status presentation, brands command/tool rows more clearly, and trims chat typography spacing in dense transcript areas.",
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
          "Codex, Gemini, Grok, Cursor, OpenCode, and provider health paths are sturdier around runtime events, discovery, process cleanup, and idle sessions.",
        details:
          "Provider runtime ingestion now handles more canonical event shapes, Gemini ACP probing is more defensive, provider service behavior has broader coverage, idle runtime cleanup was tightened, process runner handling is safer, and Codex review/compaction progress is easier to reconcile.",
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
          "This release adds Codex-like workspace folder creation, associated worktree metadata handling, file-only workspace search, settings search deep links, and harder Gemini probe handling so workspace state stays more predictable across chat and editor surfaces.",
      },
      archivedFeature("transcript-turn-stability"),
      archivedFeature("browser-and-copy-flow"),
      archivedFeature("settings-and-density"),
      archivedFeature("editor-and-kanban-polish"),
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
          "Usage limits and pace now show up in the chat environment, settings, and compact controls for Codex, Claude, Cursor, and Gemini.",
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
          "Recent views are tracked in a dedicated store, activated through shared route logic, and covered by browser and unit tests so switching does not lose terminal state or collide with existing global shortcuts.",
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
        title: "Chats can be hidden",
        description:
          "A new sidebar section toggle lets you hide the standalone Chats footer list while keeping Projects available.",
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
          "The app now starts from `~/.synara`, carries the Synara environment variables through the desktop and server runtime, and safely imports data from previous installations on first launch.",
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
          "Synara can now launch and monitor Kilo Code sessions alongside Codex, Claude, Cursor, OpenCode, and Gemini, with health checks, settings, mentions, handoff, and model compatibility wired through the app.",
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
        title: "Old inactive threads hide after seven days",
        description:
          "The retention job now hides stale inactive threads from the app in batches, publishes maintenance progress, and protects running work and approvals while keeping database history available for long-term stats.",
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
          "A new migration reconciles older imported databases whose migration history skipped required schema changes, preventing missing-column crashes after import.",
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
        id: "gemini-provider-support",
        title: "♊ Gemini support is here",
        description:
          "Use Gemini alongside Codex and Claude Agent, with provider-aware models and handoff support built into the app.",
      },
      {
        id: "custom-provider-binaries",
        title: "🛠️ Custom binary paths for every provider",
        description:
          "Point Synara at your own Codex, Claude, or Gemini binary when your setup lives outside the default install path.",
      },
      archivedFeature("assistant-selections-as-context"),
      archivedFeature("stronger-thread-continuity"),
      archivedFeature("stability-and-update-polish"),
    ],
  },
  archivedRelease("0.0.30"),
  archivedRelease("0.0.29"),
];
