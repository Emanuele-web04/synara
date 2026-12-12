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

import type { WhatsNewEntry } from "./logic";

export const WHATS_NEW_ENTRIES: readonly WhatsNewEntry[] = [
  {
    version: "2.1.0",
    date: "Dec 12",
    features: [
      {
        id: "mates-keep-you-posted",
        title: "Mates keep you posted",
        description:
          "Mates send a short line before each step, recap their own finished tasks, and hand work to each other as messages. Notifications show the mate's name and mascot.",
        details:
          "Pick a mate's model in its chat. When a task ends with a pull request, the mate asks before merging. Stopped work stays quiet. Mates are in Beta and require Synara Alto on Stable.",
      },
      {
        id: "quit",
        title: "Quit without the extra question",
        description:
          "Synara quits right away when nothing is running and asks only while chats run, offering to resume them on the next launch.",
        details:
          "Check Quit without asking to stop the question, and turn it back on with Ask before quitting in Settings → Advanced.",
      },
      {
        id: "shortcuts",
        title: "Faster layout shortcuts",
        description:
          "⌘S toggles the sidebar, and ⌘⌥J opens a terminal beside the chat. On Windows and Linux, use Ctrl+S and Ctrl+Alt+J.",
        details:
          "The code editor still saves with ⌘S while it has focus. Bind Toggle right dock in Settings → Keyboard shortcuts.",
      },
      {
        id: "antigravity",
        title: "Easier Antigravity sign-in and real usage",
        description:
          "Adding an Antigravity account no longer ends on Google's Error 404 page, and Analytics counts Antigravity tokens from its own records.",
      },
      {
        id: "lighter",
        title: "Lighter when idle",
        description:
          "Synara returns unused memory once it is idle, wakes the backend less often, and starts faster before a database upgrade on macOS.",
        details:
          "Idle provider processes now stop after 90 seconds, so the next message in an idle chat may start one again.",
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
  {
    version: "1.1.0",
    date: "Nov 2",
    features: [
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
        id: "languages",
        title: "Use Synara in Spanish",
        description:
          "Choose English, Spanish or System in Settings → General → Language. The interface and native menus follow your preference.",
        details:
          "Your messages, provider output and code remain unchanged. An already loaded editor may need the offered reload to update its engine labels. Simplified Chinese is available in Synara Beta.",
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
    ],
  },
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
  {
    version: "1.0.9",
    date: "Oct 25",
    features: [
      {
        id: "native-editor-stable",
        title: "Native code editing in Stable",
        description:
          "Files, editable diffs and previews now share the Code OSS editing engine, with TypeScript and JavaScript intelligence, navigation, rename and debugging.",
        details:
          "Editor commands appear in Shortcuts and Keybindings. Existing save and conflict handling remain in charge; large previews keep their lightweight fallback. Debugging executes workspace code and downloads its debugger on first use.",
      },
      {
        id: "connectors-stable",
        title: "Connect your tools in Stable",
        description:
          "Settings → Connectors is now available in Stable. Sign in to supported remote MCP tools once and use them from compatible provider sessions.",
        details:
          "Provider support varies. New sessions receive connected tools; running sessions retain their original set. Stable and Beta keep separate credentials and data homes, and diagnostics remain Beta-only.",
      },
      {
        id: "stop-progress",
        title: "More reliable Stop and progress recovery",
        description:
          "Stop retries stay attached to their original runtime and turn. Command progress retains its identity across recovery, and provider errors show readable messages.",
        details:
          "A retry cannot stop a replacement runtime or a later turn. Uncertain or failed stops remain reported as such, while queued messages survive interrupt-only controls.",
      },
      {
        id: "goals-opencode",
        title: "Visible goals and isolated OpenCode sign-in",
        description:
          "A new /goal in an idle chat starts with a visible message. OpenCode sign-in and cold model discovery use private servers when the installed CLI supports them.",
        details:
          "Plan mode and existing goals retain their current behavior. Native clients can discover visible-goal startup support. Authentication terminals keep usable colors even when the server inherited a minimal terminal environment.",
      },
      {
        id: "workspace-refinements",
        title: "Project logos and clearer workspace controls",
        description:
          "Projects use detected local logos unless you chose a custom glyph. Hub workers no longer offer Snooze or Hub actions, and the landing pattern stays continuous beneath the composer.",
      },
      {
        id: "backup-platform",
        title: "Compressed recovery backups and accurate Mac requirements",
        description:
          "New pre-migration SQLite backups are compressed, with recovery support for both formats. Mac packages declare macOS 13 as their minimum and updater feeds enforce it.",
        details:
          "Backup creation still requires scratch space for the snapshot and compressed output. Existing backups remain readable. This release also updates the build toolchain to Bun 1.4.4 for security fixes.",
      },
    ],
  },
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
  {
    version: "1.0.8",
    date: "Oct 23",
    features: [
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
    ],
  },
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
  {
    version: "1.0.6",
    date: "Oct 16",
    features: [
      {
        id: "long-chats",
        title: "Less waiting in long conversations",
        description:
          "Long chats avoid repeated history scans during streaming, task updates and checkpoint work.",
        details:
          "Full conversation history remains available. The server reads only the context each operation needs and resolves outstanding requests and task snapshots in one pass.",
      },
      {
        id: "parallel-work",
        title: "Smoother parallel agent work",
        description:
          "Live streams avoid redundant replay polls, and bursts of repository and file updates share bounded refreshes.",
        details:
          "Refreshes retain a final trailing read. Requests wait in bounded queues before consuming server capacity; cancellation and uncertain-delivery recovery keep their existing safeguards. The misleading server-busy popup has been removed; real reconnect notices remain.",
      },
      {
        id: "session-recovery",
        title: "Keep live work attached to the right turn",
        description:
          "Runtime reconciliation preserves the active native turn and reaches older waiting sessions through paged scans.",
        details:
          "Provider handoffs allow their durable outcome to settle without replaying native stop or start operations. Inspect the resulting chat and workspace before assuming an interrupted action failed.",
      },
      {
        id: "provider-models",
        title: "More reliable provider model controls",
        description:
          "Claude effort, thinking and fast-mode capabilities follow metadata from your installed CLI when available.",
        details:
          "Unset effort keeps Claude Code’s own default. Partial model discovery no longer replaces or persists over the last complete catalog; fallback results are retried on demand after a short cooldown. Existing models, accounts and sessions remain yours.",
      },
      {
        id: "antigravity-usage",
        title: "Correct Antigravity quota pools",
        description:
          "Antigravity usage reads the matching OAuth client and quota summary, with a legacy fallback.",
        details: "Quota availability still depends on the provider account and endpoint response.",
      },
      {
        id: "workspace-polish",
        title: "Clearer input and dependable diffs",
        description:
          "The ASCII background stays clear of the composer, command menus stay opaque, and Git diffs respect their required path prefixes.",
        details:
          "Custom Git prefix settings no longer break patch parsing or worktree transfers. Internal Codex moderation metadata no longer appears as conversation activity; actual provider errors still appear and older activity rows are preserved.",
      },
    ],
  },
  {
    version: "1.0.6-beta.1",
    date: "Oct 15",
    features: [
      {
        id: "connectors",
        title: "Connect your tools to Synara Beta",
        description:
          "Sign in to remote MCP services from Settings → Connectors and use their tools in supported agent sessions.",
        details:
          "Claude, Codex and OpenCode support remote HTTP connectors; ACP providers require advertised HTTP MCP support. Pi, Devin and Antigravity do not. New sessions receive connected tools. Custom URLs require public HTTPS; sign-in requires loopback. Slack needs your own OAuth app and an updated redirect URL when the desktop port changes. Stable keeps Connectors disabled.",
      },
      {
        id: "inline-visuals",
        title: "Interactive visuals inside your conversations",
        description:
          "Agents can now show charts, tables, comparisons, checklists and calculators directly in Beta chats.",
        details:
          "Native components follow your theme and font size. Desktop apps also support isolated, self-contained HTML views; browser-hosted clients show native components only. Visuals stay with their chat in the current app’s data home.",
      },
      {
        id: "composer",
        title: "A compact composer with room for your work",
        description:
          "Short drafts fit into a single row that expands for longer messages. Goals, tasks and changes sit in floating capsules above it.",
        details:
          "Open a capsule for details or use the + menu for extras. Plans remain accessible, queued drafts survive layout changes, and narrow editor panes keep branch and model controls readable. Notices and task controls use the same compact layout.",
      },
      {
        id: "activity-priority",
        title: "Find the chats that need you next",
        description:
          "Activity’s Priority section puts approvals, questions and ready plans ahead of unseen results and running work.",
        details:
          "Rows hold their place while you work through them; Clear read refreshes the list. Use mod+alt+a to cycle through chats waiting on you and unseen work. Native subagent chats stay in their parent’s cards and roster instead of filling the sidebar.",
      },
      {
        id: "simulator",
        title: "More capable iOS simulator tools",
        description:
          "Agents can launch and inspect apps, wait for screens, read bounded logs and configure test conditions, with repaired input on Xcode 27.",
        details:
          "Actions return screen evidence and report when a screen has not settled. Tools support app restarts, launch arguments and environment, appearance, text size, location and privacy settings. Input and configuration retain approval checks; app builds still use your project’s build tools.",
      },
      {
        id: "claude-permissions",
        title: "Claude keeps the permissions and session you chose",
        description:
          "Ask for approval explicitly selects Claude’s default permission mode. Changing behavior settings such as Artifacts no longer discards a resumable session.",
        details:
          "Permission descriptions distinguish Claude’s modes from Codex’s sandbox policies. Finished or interrupted foreground Claude tasks settle with their turn, without stopping background work that still owns its lifecycle. Slash-command catalog updates no longer appear as unknown transcript events.",
      },
      {
        id: "history-performance",
        title: "Less waiting on task-heavy conversations",
        description:
          "Opening a conversation with many task updates avoids repeated quadratic database scans.",
        details:
          "The query retains the same reconstructed task state and history. Stale transcript row measurements are also ignored. These fixes address specific slow-query and layout cases; they do not establish that every server or provider stall is resolved.",
      },
      {
        id: "claude-usage",
        title: "Clearer Claude token totals",
        description:
          "Resumed Claude sessions avoid counting restored usage again, and Inbox separates observed cache reads from other tokens.",
        details:
          "Accounting keeps native-session and process identity, preserves child usage until a real parent result covers it, and excludes output from cache-read estimates. Historical records without enough evidence remain partial; these figures are not an independent billing statement.",
      },
      {
        id: "browser-focus",
        title: "Keep typing while an agent uses the browser",
        description:
          "Agent clicks, typing and browser inspection no longer take native focus from the composer.",
        details:
          "Native browser hover also preserves the keyboard target. Input uses the tab’s protocol connection, and restored screenshot visibility keeps its focus behavior. This does not promise every website accepts automated input.",
      },
      {
        id: "handoff",
        title: "Resolve a blocked provider switch",
        description:
          "If background tasks prevent a handoff, the composer offers Stop tasks and switch.",
        details:
          "The source keeps running until you choose that action. A failed handoff retains the source selection and its actual error instead of reporting success.",
      },
      {
        id: "landing-polish",
        title: "A new empty-chat background and smaller refinements",
        description:
          "Empty chats have an animated ASCII field, with an Appearance switch and a still version for reduced motion.",
        details:
          "The field stops when hidden or disabled and stays out of terminal views. Updated tool, app and connector icons, compact archive controls, clearer permission text, and corrected plan, voice-layout and transcript clearance make everyday controls easier to use.",
      },
      {
        id: "beta-history",
        title: "Full conversation reloads and safer recovery",
        description:
          "Since the previous Beta, native chats restore their full saved conversation and apply rollbacks made while disconnected.",
        details:
          "The 1.0.2 recent-history pager and private detail cache were removed; imported provider history retains its own loader. Reconnects restore subscriptions without replaying uncertain requests. Missing owners cannot trigger abandoned child commands, and eligible ordinary chats can continue after an unexpected shutdown while approvals, goals, Hubs and scheduled work retain their own recovery rules.",
      },
      {
        id: "beta-hubs",
        title: "Clearer Hub navigation and consistent permissions",
        description:
          "Hubs appears in the main rail, with coordinator rows, worker navigation and settings beside your projects.",
        details:
          "Hiding Hubs again is respected. Check-ins use the coordinator’s current access mode; new workers inherit a supported mode or fall back to Ask for approval. Verified Claude Auto capability remains tied to the model and account. Gateway and External MCP callers can select a configured provider account for new work and automations.",
      },
      {
        id: "beta-computer",
        title: "Paste files and recover Computer Use actions",
        description:
          "On macOS, agents can paste workspace images and files, preserve supported clipboard formats and recover expired foreground requests.",
        details:
          "A newer human clipboard copy is retained. Native targeting excludes unrelated or parked document trees and cursor overlays. Input listeners recover with readiness checks, state and scroll progress avoid false repetition blocks, and uncertain text delivery is not replayed automatically. App outcomes still need verification.",
      },
      {
        id: "beta-browser",
        title: "Browser tabs keep their place through ordinary switches",
        description:
          "Inactive browser tabs stay warm longer, preserving forms, scroll and page state until runtime limits require suspension.",
        details:
          "Hidden tabs can suspend earlier under pressure. Suspended pages and tabs whose desktop window was replaced reload their saved URL when reopened; unsaved state is not guaranteed indefinitely. Desktop HTTP requests also avoid the macOS Electron socket failure.",
      },
      {
        id: "beta-session",
        title: "Protect live sessions and resume Claude deliberately",
        description:
          "Active provider work is protected from stale cleanup decisions, delayed completion events and event-loop stalls.",
        details:
          "Claude’s long-idle resume review is off by default; enable it in Providers when you want the choice. Agent and automation sends are not held for that personal review. Nested Codex sessions preserve user configuration and source-account identity, startup reconciliation respects live ownership, and behavior-only Claude settings retain resume ownership.",
      },
      {
        id: "beta-navigation",
        title: "More control over chat headers and sidebar order",
        description:
          "Turn Thread tabs off for a simpler header, and disable Working and unread on top for chronological Recently active ordering.",
        details:
          "Rows stay anchored during pointer interaction; the Automations badge counts configured automations. Working for and Worked for use compact disclosures, and background completions keep an active response together. First-message naming survives replay without overwriting manual titles.",
      },
      {
        id: "beta-provider-polish",
        title: "Provider and workspace refinements since the last Beta",
        description:
          "Pi reports missing installations accurately, Grok 4.7 Build Fast offers Extra High, and access-mode changes keep idle work settled.",
        details:
          "Provider effort and availability still depend on installed runtimes and accounts. Windows executable resolution prefers spawn-safe candidates; process scans no longer block POSIX maintenance, named pipes cannot strand ordinary file workers, and the context ring, file-read icon, Hubs empty state and Skip setup keyboard focus are corrected. Shared TypeScript preparation is serialized.",
      },
    ],
  },
  {
    version: "1.0.5",
    date: "Oct 15",
    features: [
      {
        id: "inline-visuals",
        title: "Interactive visuals inside your conversations",
        description:
          "Agents can now show charts, tables, comparisons, checklists and calculators directly in Stable chats.",
        details:
          "Native components follow your theme and font size. Desktop apps also support isolated, self-contained HTML views; browser-hosted clients show native components only. Visuals stay with their chat in the current app’s data home.",
      },
      {
        id: "composer",
        title: "A compact composer with room for your work",
        description:
          "Short drafts fit into a single row that expands for longer messages. Goals, tasks and changes sit in floating capsules above it.",
        details:
          "Open a capsule for details or use the + menu for extras. Plans remain accessible, queued drafts survive layout changes, and narrow editor panes keep branch and model controls readable. Notices and task controls use the same compact layout.",
      },
      {
        id: "activity-priority",
        title: "Find the chats that need you next",
        description:
          "Activity’s Priority section puts approvals, questions and ready plans ahead of unseen results and running work.",
        details:
          "Rows hold their place while you work through them; Clear read refreshes the list. Use mod+alt+a to cycle through chats waiting on you and unseen work. Native subagent chats stay in their parent’s cards and roster instead of filling the sidebar.",
      },
      {
        id: "simulator",
        title: "More capable iOS simulator tools",
        description:
          "Agents can launch and inspect apps, wait for screens, read bounded logs and configure test conditions, with repaired input on Xcode 27.",
        details:
          "Actions return screen evidence and report when a screen has not settled. Tools support app restarts, launch arguments and environment, appearance, text size, location and privacy settings. Input and configuration retain approval checks; app builds still use your project’s build tools.",
      },
      {
        id: "claude-permissions",
        title: "Claude keeps the permissions and session you chose",
        description:
          "Ask for approval explicitly selects Claude’s default permission mode. Changing behavior settings such as Artifacts no longer discards a resumable session.",
        details:
          "Permission descriptions distinguish Claude’s modes from Codex’s sandbox policies. Finished or interrupted foreground Claude tasks settle with their turn, without stopping background work that still owns its lifecycle. Slash-command catalog updates no longer appear as unknown transcript events.",
      },
      {
        id: "history-performance",
        title: "Less waiting on task-heavy conversations",
        description:
          "Opening a conversation with many task updates avoids repeated quadratic database scans.",
        details:
          "The query retains the same reconstructed task state and history. Stale transcript row measurements are also ignored. These fixes address specific slow-query and layout cases; they do not establish that every server or provider stall is resolved.",
      },
      {
        id: "claude-usage",
        title: "Clearer Claude token totals",
        description:
          "Resumed Claude sessions avoid counting restored usage again, and Inbox separates observed cache reads from other tokens.",
        details:
          "Accounting keeps native-session and process identity, preserves child usage until a real parent result covers it, and excludes output from cache-read estimates. Historical records without enough evidence remain partial; these figures are not an independent billing statement.",
      },
      {
        id: "browser-focus",
        title: "Keep typing while an agent uses the browser",
        description:
          "Agent clicks, typing and browser inspection no longer take native focus from the composer.",
        details:
          "Native browser hover also preserves the keyboard target. Input uses the tab’s protocol connection, and restored screenshot visibility keeps its focus behavior. This does not promise every website accepts automated input.",
      },
      {
        id: "handoff",
        title: "Resolve a blocked provider switch",
        description:
          "If background tasks prevent a handoff, the composer offers Stop tasks and switch.",
        details:
          "The source keeps running until you choose that action. A failed handoff retains the source selection and its actual error instead of reporting success.",
      },
      {
        id: "landing-polish",
        title: "A new empty-chat background and smaller refinements",
        description:
          "Empty chats have an animated ASCII field, with an Appearance switch and a still version for reduced motion.",
        details:
          "The field stops when hidden or disabled and stays out of terminal views. Updated tool, app and connector icons, compact archive controls, clearer permission text, and corrected plan, voice-layout and transcript clearance make everyday controls easier to use.",
      },
    ],
  },
  {
    version: "1.0.4",
    date: "Oct 13",
    features: [
      {
        id: "computer-paste",
        title: "Paste images and files with Computer Use",
        description:
          "On macOS, agents can paste workspace images and files into native apps, alongside text.",
        details:
          "Paste preserves supported clipboard contents and reports whether they were restored, without overwriting a newer copy you made. Files must belong to the task workspace. The agent still needs an authorized target and must verify that the app actually uploaded or saved the result.",
      },
      {
        id: "long-chats",
        title: "Open long chats faster and keep your place",
        description:
          "Long conversations open and switch more quickly, with fewer jumps while you read older messages.",
        details:
          "Content-aware row heights, bounded estimates and reusable measurements reduce layout work. Startup avoids a duplicate conversation subscription, and process cleanup no longer blocks the server with synchronous process scans. Full saved history remains available; scrolling away from the bottom keeps you in control.",
      },
      {
        id: "browser-continuity",
        title: "Switch browser tabs without losing the page",
        description:
          "Inactive browser tabs stay loaded longer, preserving page state, forms and scroll position through ordinary switches.",
        details:
          "A bounded runtime budget suspends older hidden pages when needed. Suspended agent tabs and tabs whose desktop window was replaced restore their saved URL when reopened. Tab switches also avoid a frame with both pages hidden.",
      },
      {
        id: "session-recovery",
        title: "Safer recovery for interrupted work",
        description:
          "Active sessions are better protected from delayed events, server stalls and idle cleanup. Eligible chats continue after an unexpected shutdown.",
        details:
          "Recovery asks the agent to check existing work before repeating it. Pending approvals and questions, subagents, delegated tasks, goals, Hubs and scheduled work keep their own recovery paths. Late Codex completion events cannot finish a newer turn, and provider cleanup rechecks live activity before stopping a session.",
      },
      {
        id: "sidebar-order",
        title: "A steadier sidebar, with ordering you control",
        description:
          "Chat rows hold their position while you point or click, including when you open a subagent.",
        details:
          "Turn Working and unread on top off in Settings to keep Recently active order strictly chronological. The Automations badge now counts configured automations, matching the All tab, instead of unresolved runs.",
      },
      {
        id: "hub-access",
        title: "Hubs keep the access mode you chose",
        description:
          "Coordinator check-ins use the coordinator chat’s current permissions, and new workers inherit a compatible access mode.",
        details:
          "If a worker’s provider cannot use inherited Auto mode, it starts in Ask for approval. Verified Claude Auto support stays tied to the same model and account; Devin also recognizes Ask Everytime where its catalog offers it.",
      },
      {
        id: "computer-recovery",
        title: "More reliable Computer Use recovery",
        description:
          "Expired foreground requests can be requested again, stalled input listeners restart, and verified progress no longer triggers false repetition blocks.",
        details:
          "Native targeting excludes unowned or parked document trees and the driver’s cursor overlay. Text results keep uncertain delivery explicit instead of inventing a character count. Successful tool dispatch still requires a check of the app’s actual result.",
      },
      {
        id: "provider-fixes",
        title: "Clearer provider setup and effort choices",
        description:
          "Pi correctly reports an unconfigured installation, and Grok 4.7 Build Fast offers Extra High effort.",
        details:
          "Pi keeps SDK-only setups available when credentials exist, without loading native modules during health checks. Provider preparation is bounded while process retirement retains its ownership safeguards.",
      },
      {
        id: "everyday-fixes",
        title: "Small fixes throughout the workspace",
        description:
          "The context meter’s progress ring is back, file reads use a book icon, and background completions keep an active response together.",
        details:
          "Chat and worktree names remain tied to the first message during queued replay, without overwriting a manual title. Hubs has a proper empty page, Skip setup has usable spacing and keyboard focus, and opening a named pipe in the workspace no longer blocks unrelated file requests on macOS or Linux.",
      },
    ],
  },
  {
    version: "1.0.3",
    date: "Oct 11",
    features: [
      {
        id: "hubs-navigation",
        title: "Hubs is easier to find and manage",
        description:
          "Hubs now appears in the main rail by default, with coordinator rows aligned with your project sidebar.",
        details:
          "Existing settings reveal Hubs once; hiding it again from Customize is respected. Expand worker chats, pin the coordinator or open Hub settings from its row.",
      },
      {
        id: "conversation-recovery",
        title: "A simpler conversation reload",
        description:
          "Native chats restore their full projected conversation from the server, including rollbacks made while you were disconnected.",
        details:
          "The recent-history pager and private detail cache introduced in 1.0.2 have been removed. Ordinary refreshes still preserve newer streamed text, while recovery snapshots remove reverted messages. Imported provider history keeps its Load earlier messages control.",
      },
      {
        id: "provider-recovery",
        title: "Recover without replaying abandoned work",
        description:
          "Restart recovery avoids resending child-agent commands when their owning chat is missing or deleted.",
        details:
          "Unsent work is blocked, uncertain delivery remains uncertain, and unrelated chats remain usable. Claude compaction reviews with a missing owner stay held. Deleting a chat clears queued work before optional computer cleanup.",
      },
      {
        id: "mac-http",
        title: "More reliable desktop requests on macOS",
        description:
          "Desktop HTTP requests use a maintained runtime dispatcher to avoid the Electron socket crash on macOS.",
        details:
          "The desktop keeps the existing fetch API and error behavior while initializing the dispatcher before requests begin.",
      },
      {
        id: "work-labels",
        title: "Cleaner work labels in the transcript",
        description:
          "Working for and Worked for use compact text labels, with a disclosure for finished tools and narration.",
        details:
          "The labels follow your chat font size and remove model badges and completion icons. Finished work can still be expanded, and disabling finished-turn folding keeps it visible.",
      },
    ],
  },
  {
    version: "1.0.2",
    date: "Oct 11",
    features: [
      {
        id: "hubs-stable",
        title: "Hubs comes to Stable",
        description:
          "Bring a coordinator, parallel worker chats, shared instructions and a versioned Library together in one Hub.",
        details:
          "Work across linked repositories or use a Hub for research, writing and planning. New Hubs run up to three workers at once; choose one to eight in Hub settings. Excess work waits in a persistent queue. Resolve worker approvals from the coordinator chat, pause or archive the Hub, and keep delivered files in the Library. Only you can approve worker requests. Stable and Beta retain separate Hubs and data; Beta data is not copied back.",
      },
      {
        id: "subagents",
        title: "Follow subagents without losing the conversation",
        description:
          "Claude and Codex child agents now have their own conversations, with compact launch cards and a roster in Environment and the right dock.",
        details:
          "Inspect available briefs, current steps, elapsed time and result; open, message, background or stop supported runs. Nested and repeated invocations keep their own identity. Codex children with encrypted briefs show their task name instead. Background results remain visible after the parent finishes; stopped work is shown as stopped rather than completed.",
      },
      {
        id: "todos",
        title: "Ask your agent to maintain Tasks",
        description:
          "Supported agent sessions can create, list and update the to-dos in your Tasks list directly from a chat.",
        details:
          "Set notes, priority, due date and project, mark a to-do complete or reopen it. Retried creates use a request ID to avoid duplicates. These tools maintain the list; they do not dispatch the to-do to an agent. Synara permissions still apply.",
      },
      {
        id: "mcp-accounts",
        title: "Choose the account your integrations use",
        description:
          "Agent gateway and External MCP callers can discover and select a configured provider account when creating work.",
        details:
          "Account-specific model discovery and validation use the selected instance. Calls without an instance keep the default account, and completed tasks release their concurrency capacity after restart.",
      },
      {
        id: "thread-tabs",
        title: "Choose a simpler chat header",
        description:
          "Turn Thread tabs off in Settings to show just the current conversation title in the desktop chat header.",
        details:
          "Tabs remain on by default. When enabled, readable widths and an overflow menu keep open conversations accessible without repeating the parent title.",
      },
      {
        id: "turns",
        title: "A clearer record of each turn",
        description:
          "Turn headers and compact work groups make long conversations easier to scan, including interrupted turns and background tasks.",
        details:
          "Claude Monitor wake-ups appear as compact disclosures. Tool groups use clearer action summaries and icons, while assistant text and activity retain their chronological order. Live follow survives layout changes and thread switches; scrolling away keeps you in control.",
      },
      {
        id: "history",
        title: "Reopen long conversations faster",
        description:
          "Recent messages load first, with Load earlier messages for older history and a private local cache for quicker reopening.",
        details:
          "Search, pinned messages and message links load the pages they need. Cached approvals, questions and queued sends wait for authoritative synchronization. Paging does not truncate saved history or exports; unavailable browser storage falls back to normal loading.",
      },
      {
        id: "queue",
        title: "Stop also pauses your queued follow-ups",
        description:
          "Queued messages stay put after you stop a turn, encounter an error or hit a usage limit.",
        details:
          "Use Resume when you are ready. The pause survives reload, and an older rate-limit event does not pause an unrelated turn. Draft edits, attachments and failed sends remain recoverable instead of disappearing during thread creation or synchronization.",
      },
      {
        id: "fork-diff",
        title: "Branch from the message you chose",
        description:
          "Provider session forks now respect the selected message, and each chat remembers its own stacked or split diff layout.",
        details:
          "Choose a default Diff layout in Settings without overwriting existing chat choices. Checkpoint initialization survives restart; Undo refuses to run while another chat is editing the same workspace. Detached Git status and automatic branch publication are handled more reliably.",
      },
      {
        id: "providers",
        title: "More dependable provider sessions",
        description:
          "OpenCode v2 reconnects avoid duplicate text, Pi gets more time for its first startup, and Claude shows whether Fast mode is actually serving.",
        details:
          "Oh My Pi preserves explicit model choices and hides internal roles. Droid custom answers, Cursor prompt usage and completed OpenCode reasoning are retained. Antigravity reports quota and OAuth failures accurately and uses discovered effort levels. Claude resumes long-idle sessions without a review by default; an optional Providers setting offers summary or full-session resume. Nested Codex sessions keep their own gateway and user configuration.",
      },
      {
        id: "recovery",
        title: "Recover connections without duplicating work",
        description:
          "Socket recovery restores subscriptions while keeping uncertain sends visible and avoiding automatic request replay.",
        details:
          "Provider recovery distinguishes abandoned starts from live connecting sessions and active message streams. Settled messages, buffered text, late image results and pending interactions retain their turn ownership after reconnects, stops and restarts.",
      },
      {
        id: "polish",
        title: "Small improvements throughout the workspace",
        description:
          "Readable chat tabs, higher-contrast light terminals, a steadier context gauge and a working Create project action improve everyday use.",
        details:
          "Composer panels align with the input and keep the transcript readable on glass. Folder names stay visible in Activity, linked right-to-left text keeps its direction, and voice waveforms fill wide tracks. Hidden browser panels release stale bounds. Changing access on an idle chat no longer starts its provider or expands finished work.",
      },
    ],
  },
  {
    version: "1.0.2-beta.1",
    date: "Oct 11",
    features: [
      {
        id: "subagents",
        title: "Follow subagents without losing the conversation",
        description:
          "Claude and Codex child agents now have their own conversations, with compact launch cards and a roster in Environment and the right dock.",
        details:
          "Inspect each brief, current step, elapsed time and result; open, message, background or stop supported runs. Nested and repeated invocations keep their own identity. Background results remain visible after the parent finishes; stopped work is shown as stopped rather than completed.",
      },
      {
        id: "turns",
        title: "A clearer record of each turn",
        description:
          "Turn headers and compact work groups make long conversations easier to scan, including interrupted turns and background tasks.",
        details:
          "Claude Monitor wake-ups appear as compact disclosures. Tool groups use clearer action summaries and icons, while assistant text and activity retain their chronological order. Live follow survives layout changes and thread switches; scrolling away keeps you in control.",
      },
      {
        id: "history",
        title: "Reopen long conversations faster",
        description:
          "Recent messages load first, with Load earlier messages for older history and a private local cache for quicker reopening.",
        details:
          "Search, pinned messages and message links load the pages they need. Cached approvals, questions and queued sends wait for authoritative synchronization. Paging does not truncate saved history or exports; unavailable browser storage falls back to normal loading.",
      },
      {
        id: "queue",
        title: "Stop also pauses your queued follow-ups",
        description:
          "Queued messages stay put after you stop a turn, encounter an error or hit a usage limit.",
        details:
          "Use Resume when you are ready. The pause survives reload, and an older rate-limit event does not pause an unrelated turn. Draft edits, attachments and failed sends remain recoverable instead of disappearing during thread creation or synchronization.",
      },
      {
        id: "todos",
        title: "Ask your agent to maintain Tasks",
        description:
          "Supported agent sessions can create, list and update the to-dos in your Tasks list directly from a chat.",
        details:
          "Set notes, priority, due date and project, mark a to-do complete or reopen it. Retried creates use a request ID to avoid duplicates. These tools maintain the list; they do not dispatch the to-do to an agent. Synara permissions still apply.",
      },
      {
        id: "hub-approvals",
        title: "Resolve Hub worker approvals in one place",
        description:
          "In Synara Beta, pending worker approvals appear above the coordinator composer, with links to the worker conversation.",
        details:
          "Approve once, allow the session when supported, decline or cancel the worker turn. Answering in either conversation clears the request in both. Only you can approve; the coordinator has no approval tool. Queued Hub tasks inherit the coordinator access mode unless explicitly overridden.",
      },
      {
        id: "fork-diff",
        title: "Branch from the message you chose",
        description:
          "Provider session forks now respect the selected message, and each chat remembers its own stacked or split diff layout.",
        details:
          "Choose a default Diff layout in Settings without overwriting existing chat choices. Checkpoint initialization survives restart; Undo refuses to run while another chat is editing the same workspace. Detached Git status and automatic branch publication are handled more reliably.",
      },
      {
        id: "providers",
        title: "More dependable provider sessions",
        description:
          "OpenCode v2 reconnects avoid duplicate text, Pi gets more time for its first startup, and Claude shows whether Fast mode is actually serving.",
        details:
          "Oh My Pi preserves explicit model choices and hides internal roles. Droid custom answers, Cursor prompt usage and completed OpenCode reasoning are retained. Antigravity preserves quota and OAuth failures, bounds helper cleanup and chooses effort only from discovered capabilities.",
      },
      {
        id: "polish",
        title: "Small improvements throughout the workspace",
        description:
          "Readable chat tabs, higher-contrast light terminals, a steadier context gauge and a working Create project action improve everyday use.",
        details:
          "Composer panels no longer cover the transcript on glass. Linked right-to-left text keeps its direction, the voice waveform fills wide tracks, and hidden browser panels release stale bounds. Beta data import preserves this installation’s runtime identity.",
      },
    ],
  },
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
  {
    version: "0.9.1",
    date: "Sep 22",
    features: [
      {
        id: "claude-opus-5-5",
        title: "Claude Opus 5.5",
        description:
          "Select Claude Opus 5.5 with the right model name and effort controls; the Opus alias now resolves to 5.5.",
        details:
          "The Claude Code runtime and your account determine availability. Existing explicit model choices remain unchanged.",
      },
      {
        id: "gpt-6-sol-luna",
        title: "GPT-6 Sol & Luna",
        description: "Choose GPT-6 Sol or Luna in Codex with model-specific reasoning options.",
        details:
          "Sol offers Low through Ultra effort; Luna offers Low through Max. GPT-6 Astra remains the default for chat, and GPT-6 Luna is the default for Git writing. Your installed Codex runtime and account determine which models are available.",
      },
      {
        id: "environment-tasks",
        title: "Find tasks created from an environment",
        description:
          "The Environment panel now shows tasks created from it, with direct navigation and clearer status.",
      },
      {
        id: "computer-control",
        title: "Clearer Computer control",
        description:
          "Computer previews and settings better explain which window is targeted and when control is available.",
      },
      {
        id: "opencode-recovery",
        title: "More reliable OpenCode startup",
        description:
          "Synara finds OpenCode across common installation paths and explains when a CLI lacks the managed-session tools it needs.",
      },
      {
        id: "release-performance",
        title: "Less repeated work",
        description:
          "Streaming, sidebar, Git, simulator and provider paths avoid redundant reads or rendering; release builds reuse verified artifacts where possible.",
        details: "These are targeted optimizations, not a universal speed or battery-life claim.",
      },
      {
        id: "small-fixes",
        title: "Polish across longer sessions",
        description:
          "Long durations include days, model favorites behave more predictably, and deleting active tasks handles cleanup more safely.",
      },
    ],
  },
  {
    version: "0.9.0",
    date: "Sep 21",
    features: [
      {
        id: "computer-beta",
        title: "Computer Use beta — macOS first",
        description:
          "Ask Synara to work with Mac apps and browsers. Computer Use is in beta and available on macOS only for this release; Linux is coming soon.",
        details:
          "Use /computer-use followed by a task, or opt in to Computer control in Settings. Guided Accessibility, Input Monitoring and Screen Recording setup, task approvals, background-first actions, human-readable activity and a window-specific preview keep the work visible. Stop ends the task; physical Escape interrupts the current action when Input Monitoring is granted. Closing the preview only hides it. App compatibility varies during beta.",
      },
      {
        id: "computer-preview",
        title: "Follow the app your agent is using",
        description:
          "A compact, draggable preview follows the targeted window or browser tab, with an expand control and clearer action cards.",
        details:
          "The preview retains its last frame through short gaps and uses bounded stills when a live stream is unavailable. It does not fall back to capturing the whole desktop. Preview frames are local feedback; they are not automatically streamed into model context.",
      },
      {
        id: "project-import",
        title: "Bring your Codex and Claude Code projects",
        description:
          "Discover local projects and import their conversations into Synara with a source picker, search, selection and progress.",
        details:
          "Choose which projects and sessions to bring over, include archived conversations when needed, and select a replacement folder for moved projects. Imports preserve source history, retain completed legacy turns and resume from separate provider session copies. Failed items can be retried without duplicating completed imports.",
      },
      {
        id: "model-presets",
        title: "Favorite a model and its effort together",
        description:
          "The tabbed model picker saves starred model-and-effort combinations for quick reuse.",
        details:
          "Refreshed Codex discovery keeps current provider model metadata in sync. Favorites preserve the selected effort, unsupported options are normalized, and the picker stays stable while adjusting reasoning effort.",
      },
      {
        id: "claude-cache",
        title: "See and review Claude prompt-cache usage",
        description:
          "Inspect observed cache reads and writes, and review expensive context resumptions before sending.",
        details:
          "Cache evidence persists across reconnects. When a resume needs review, continue with full context, compact then send, or cancel. Native compaction holds the original message until it finishes and shows progress. Cache observations and lifetime estimates are not a guarantee of a future cache hit or provider billing.",
      },
      {
        id: "claude-context",
        title: "Clearer Claude context budgets",
        description:
          "Context-budget changes are applied safely, and the interface shows the runtime budget actually in use.",
        details:
          "Local transcript diagnostics also report cache usage. Model and context changes no longer silently present stale runtime limits as the active budget.",
      },
      {
        id: "claude-artifacts",
        title: "Opt in to Claude Artifacts",
        description: "Enable Claude Artifacts, /design and /slides from Claude provider settings.",
        details:
          "Artifacts are off by default in Synara sessions. After enabling them, start a new session; availability depends on the installed Claude version and account. Unavailable commands now explain the requirement instead of silently failing.",
      },
      {
        id: "codex-questions",
        title: "Answer Codex questions without blocking the task",
        description:
          "Non-blocking question cards let supported Codex sessions keep working while you prepare a reply.",
        details:
          "Question state and responses are reconciled across updates. Blocking multiple-choice questions can also be cancelled when you do not want to answer.",
      },
      {
        id: "codex-resets",
        title: "Use your banked Codex resets",
        description:
          "View available reset credits and redeem one from usage panels after explicit confirmation.",
        details:
          "Synara rechecks the account and current limits before spending a credit. A reset is available when the five-hour or weekly limit has 10% or less remaining. Retrying an uncertain result checks the same attempt rather than spending another credit.",
      },
      {
        id: "chat-drag",
        title: "Drag chats into context or a split pane",
        description:
          "Drop a chat into the composer to mention it, or into the workspace to open a split view.",
        details:
          "Activity ordering follows your latest message rather than background assistant updates, making it easier to return to the conversations you actually touched.",
      },
      {
        id: "pull-request-actions",
        title: "More useful pull request controls",
        description:
          "PR status controls expose relevant actions, pending feedback and richer chat hover cards.",
        details:
          "Pull request lookups are cached and sidebar badges poll less often. Commit authors remain visible even without a linked GitHub account, and redundant settled status rows are removed.",
      },
      {
        id: "gateway-results",
        title: "Delegated task results come back automatically",
        description:
          "Eligible tasks created through Agent Gateway can return their completed result to the originating task.",
        details:
          "Durable delivery waits for the child output to settle and ties the result to the initial delegated run. This is a scoped completion handoff, not a promise that every long-running goal automatically reports back.",
      },
      {
        id: "transcript-polish",
        title: "A quieter, clearer live transcript",
        description:
          "Ongoing tool work uses one compact accordion line with the latest human-readable status.",
        details:
          "GitHub-style note, tip, important, warning and caution alerts render in chat Markdown. More controls follow your chosen UI text size, and temporary-chat accents stay visible on hover.",
      },
      {
        id: "editor-streaming",
        title: "Smoother editing and streaming",
        description:
          "Inserted editor lines redraw correctly, Markdown files open in Preview, and streamed text avoids stalled reveal frames.",
        details:
          "Editing performs less repeated work. Hidden presentations stop unnecessary animation ticks, and development loading skips React Compiler overhead. These changes do not establish a universal battery-life or whole-app performance percentage.",
      },
      {
        id: "macos-refresh",
        title: "A refreshed Mac app and installer",
        description:
          "New Liquid Glass app icons and a redesigned drag-to-Applications installer give Synara a more native finish.",
        details:
          "Alternate app icon choices persist after quitting and are reapplied on launch. Default restores the bundled system-appearance behavior. The command palette and recent-view switcher also share a cleaner visual layout.",
      },
      {
        id: "provider-reliability",
        title: "More reliable sessions and provider setup",
        description:
          "Recover Stop during stuck provider startup, preserve side-chat permissions, and avoid reloading Codex history on resume.",
        details:
          "OpenCode supports current server/model metadata; mixed Codex MCP transports are repaired. Provider settings show setup health, usage profiles include providers without token telemetry, Linux zoom shortcuts reach the main process, and browser leases use the current BetterWright lifecycle.",
      },
      {
        id: "leaner-package",
        title: "Leaner desktop packaging and release checks",
        description:
          "Unused production assets are removed while required runtime resources and third-party licenses stay bundled.",
        details:
          "Release infrastructure pins the native Computer driver toolchain and validates its provenance. Canary can bootstrap its own Rust toolchain. Cross-platform process cleanup, migration checks and native packaging remain explicit verification gates.",
      },
    ],
  },
  {
    version: "0.8.4",
    date: "Sep 14",
    features: [
      {
        id: "status-cpu",
        title: "Lower CPU use while tasks are working",
        description: "Status animations share their timing, reducing repeated interface work.",
        details:
          "In three paired local Electron status-fixture samples, median total CPU time fell from 1.489 to 0.956 seconds (35.8%), GPU-process CPU from 0.894 to 0.487 seconds (45.5%), and renderer CPU from 0.577 to 0.448 seconds (22.2%) per eight-second sample. This isolated two-animation test uses the real stylesheet and macOS vibrancy; it measures CPU work in the graphics helper, not hardware GPU utilization, battery life or whole-app savings. Reduced Motion remains supported.",
      },
      {
        id: "history-memory",
        title: "Less temporary RAM for large histories",
        description:
          "History queries select the visible records before loading large message and tool bodies.",
        details:
          "In a synthetic history with 6,000 messages and 6,000 tool activities of 16 KiB each, bulk-message query-worker peak RSS fell from 565.61 to 377.48 MiB (33.3%) and bulk-activity peak RSS from 255.92 to 115.16 MiB (55.0%). Median query time fell from 43.66 to 20.44 ms and 19.15 to 7.21 ms respectively. These are three-sample query-worker measurements, including warmup, with matching returned content; they are not total Synara RAM figures.",
      },
      {
        id: "provider-memory",
        title: "Stop retaining duplicate provider output",
        description:
          "OpenCode and Pi keep less obsolete tool state, and provider cleanup retains ownership until teardown completes.",
        details:
          "In a forced-GC OpenCode comparison-key fixture with 200 outputs totaling 50 MiB, retained keys fell from 50.13 to 0.14 MiB, removing 49.99 MiB of duplicate heap; parts plus keys fell from 100.19 to 50.20 MiB. Hash creation took 24.65 ms versus 8.18 ms, trading CPU for lower retention. A separate cumulative-update fixture fell from 32.50 to 0.59 MiB. These independent fixtures cannot be added together or treated as whole-app RAM. Closed host terminals and callback buffers are also disposed more reliably.",
      },
      {
        id: "streaming-storage",
        title: "Much less rewriting during long answers",
        description:
          "Streamed text is appended in chunks and assembled at completion instead of rewriting the growing answer for every delta.",
        details:
          "For a 200 KB answer delivered in 40-byte chunks, a paired production-engine fixture reduced SQLite WAL growth from 1,346.27 to 402.48 MiB (70.1%) and median streaming time from 2,651.2 to 1,738.1 ms (34.4%). A separate follow-up reduced engine WAL from about 402 to 316.4 MiB by cutting the fixed write cost. Completion rose from 3.26 to 11.97 ms as text is assembled once. WAL volume in these controlled tests is not physical SSD writes or an everyday disk-saving percentage; history, replay and completion remain durable. Release validation also fixed embedded NUL characters truncating completed text when read through Node 24 SQLite.",
      },
      {
        id: "chat-opening",
        title: "Faster warm chat opening",
        description:
          "Shared storage-schema machinery avoids repeated setup while every read still validates current saved data.",
        details:
          "In six local Chromium development-harness samples per variant and fixture, median warm route opening fell from 570.5 to 374.5 ms (34.4%) for a short chat and from 595.3 to 326.3 ms (45.2%) for the large fixture. RPC was mocked and modules were warm. These timings measure the storage-cache change inside the refactored route, not packaged startup or model response speed. Workflow timers also update their own card without rerendering the parent transcript.",
      },
      {
        id: "responsive-runtime",
        title: "Keep commands responsive under heavy history and slow consumers",
        description:
          "Background event consumers and optional provider discovery no longer hold up the command queue.",
        details:
          "Live event delivery is bounded, with durable replay restoring missed sequences in order. Latest-turn queries fetch one indexed result per chat instead of loading every historical turn. A retained synthetic query result with 600 chats and 300,000 turns records 253.79 to 21.03 ms median and 300,000 to 600 returned rows; its hardware and repetition details were not retained, so this is limited operation-level evidence. Optional OpenCode model inventory and MCP discovery have bounded cancellation and timeouts.",
      },
      {
        id: "browser-sessions",
        title: "Browser automation with saved sessions and embedded popups",
        description:
          "The embedded browser now uses BetterWright and keeps sign-in popups inside Synara.",
        details:
          "Import eligible login cookies for the current site, or choose All sites in this profile with explicit consent. Restore protected imported sessions across restarts where secure storage is available. Saved Logins adds save/update prompts, optional autosave, account deletion, lock/unlock and master-password-protected reveal. Optional agent access discovers account metadata only; agent password filling and generation are unavailable. Browser cookies and sign-ins are shared across tasks. Browser input, redirects, cancellation, hidden captures, Retina scaling, uploads, focus restoration and stale-session recovery have also been improved.",
      },
      {
        id: "browser-previews",
        title: "Expand browser previews and improve Safari setup",
        description:
          "Floating previews open into the interactive browser, with clearer Safari access onboarding.",
        details:
          "Collapsed browser previews remain noninteractive while agents can continue operating their target. Safari setup explains Full Disk Access and uses a refreshed app-icon and Finder flow, preserves earlier choices, and can be reopened. Browser targets survive panel mounting and recover stale connections after confirmed teardown.",
      },
      {
        id: "onboarding",
        title: "A guided first run",
        description:
          "Set up providers, sign in, choose an appearance and add your first project in one flow.",
        details:
          "The interactive setup includes provider discovery and enablement, a sign-in terminal, theme selection and a feature tour. Drop a project folder into setup or choose one manually. Replay onboarding from Settings; existing installations retain completion when their last project is removed or defaults are restored.",
      },
      {
        id: "workspace-editor",
        title: "Edit workspace files directly in Synara",
        description:
          "Edit from Explorer, full-file previews and supported working-tree diffs, with a lightweight large-file fallback in Explorer.",
        details:
          "The editor follows your app theme and fonts and adds undo, redo, undoable revert-all and immediate Save controls. Explorer uses highlighting up to 1,000 lines and 250,000 characters; larger files use plain editing, with line numbers up to 20,000 lines. The full file and diff editors continue to use Pierre. Unsupported, truncated and unsafe file formats stay read-only. Cmd/Ctrl+S can be configured through the existing keybinding system.",
      },
      {
        id: "editor-autosave",
        title: "Autosave with clear conflict recovery",
        description:
          "Edits save after a 400 ms typing pause, and navigation or sending a prompt waits for pending writes.",
        details:
          "One shared draft and serialized writer coordinate Explorer, file and diff editors. Saves preserve original encoding and line endings and refresh Unstaged changes without staging. Failed or conflicting saves retain the draft in the current app session, stop automatic retries and expose explicit reload/discard or full-editor Overwrite recovery. These retained drafts are not crash-recovery backups; new typing during reload is protected.",
      },
      {
        id: "diff-workflow",
        title: "Compare refs, inspect blame and navigate changes",
        description:
          "Review gains branch or commit comparisons, line blame, word-level highlighting and direct editing of supported working files.",
        details:
          "Compare scopes are remembered per repository. Next/previous navigation, scrollbar markers and Alt+Up/Down move through changed files while the file tree follows the visible file. Blame uses the displayed base and old rename paths where needed. Binary, rename, symlink, submodule, empty-repository and SHA-256 repository cases receive more accurate handling.",
      },
      {
        id: "live-and-large-diffs",
        title: "Keep Git views fresh and large reviews usable",
        description:
          "Editor saves, watched file changes and Git operations refresh mounted diffs and file gutters.",
        details:
          "Working-tree patches over the size budget now return a clearly marked partial diff rather than failing the entire review. Truncation preserves UTF-8 boundaries and shares the budget across tracked and untracked content; AI summaries are blocked for incomplete input. Branch movement and ref comparisons refresh their displayed base instead of showing stale results.",
      },
      {
        id: "selection-chat",
        title: "Turn selected text into the next conversation",
        description: "Select assistant text to Add to Chat, Add to Side or Add to new Chat.",
        details:
          "A compact shared mini composer creates a new task with the selected context. Failed queued sends remain recoverable with bounded retries. Selection controls follow your font settings and action labels no longer clip. Side chats can choose provider and model before their first real turn, including chats with imported fork history.",
      },
      {
        id: "effort-and-extras",
        title: "A clearer composer with an effort slider",
        description:
          "Adjust supported reasoning levels with a magnetic stepped slider and keep it open after choosing a model.",
        details:
          "The slider includes supported Fast and reset controls, corrected minimum fill and drag feedback; a composer setting controls the layout. The redesigned + panel groups attachments, AppSnap, Goal, Plan, Debug and supported Fast actions. Goal insertion preserves your literal text, and Fast reset and selected skill input no longer leave stale or duplicate values.",
      },
      {
        id: "appsnap-picker",
        title: "Choose the application window to attach",
        description:
          "On macOS, AppSnap offers a window picker with app icons, titles and capture readiness.",
        details:
          "The composer can capture the frontmost document window in one click; its trailing arrow or ArrowRight opens the window list. It prefers titled documents over auxiliary windows and validates the capture target with bounded retries. Window capture still depends on the relevant macOS permissions.",
      },
      {
        id: "pr-context",
        title: "Bring pull requests into the conversation",
        description:
          "Add expandable PR context cards from Repair or Add to Chat and open task PRs in the right dock.",
        details:
          "PR context survives drafts, queues, sends and retries. Modifier-click still opens GitHub. Merge controls wait for capabilities and details and recheck them at confirmation. Environment status updates immediately after actions, ignores stale fetches, and keeps merged or closed PR status visible.",
      },
      {
        id: "project-preferences",
        title: "Remember how each project starts new chats",
        description:
          "Each project remembers Local or Worktree, with clearer names and more consistent pickers.",
        details:
          "Configured project names remain readable in narrow sidebar rows. Project, branch and environment menus share compact sizing and app typography, the environment selector is labeled Work in, and sidebar PR badges use square icon controls with accessible PR numbers.",
      },
      {
        id: "documents-wikilinks",
        title: "Maximize documents and follow workspace Wiki links",
        description:
          "Expand file and document previews across the chat area and restore their split layout.",
        details:
          "Closing the final maximized pane returns to chat. Markdown supports basic workspace-root Wiki links such as [[notes/design]], [[notes/design|Design notes]] and [[guide.pdf]]. Ordinary Markdown links remain relative to the document. Embeds, heading links and block references are not added by this change.",
      },
      {
        id: "codex-recovery",
        title: "More reliable Codex startup, steering and Markdown",
        description:
          "Retry confirmed startup failures and keep tool calls and Markdown intact across text segments and steering.",
        details:
          "Codex uses one actual SQLite home instead of database/WAL symlinks through the overlay, preserving explicit overrides and regular files. Confirmed teardown permits a startup retry; uncertain process state remains protected. Effective turn boundaries persist across reloads, adjacent Markdown is kept together, and first-task startup no longer flickers.",
      },
      {
        id: "claude-usage",
        title: "Correct Claude token totals and recover pending questions",
        description:
          "Repeated SDK content blocks no longer count the same response tokens multiple times.",
        details:
          "Context usage, processed totals, cache usage and subagent totals now retain their distinct scopes. Profile Stats uses versioned, verified accounting and explains incomplete older data instead of inventing totals. Pending questions recover after restarts and expired sessions, duplicate submissions reconcile, and overage telemetry maps to the Fable weekly sublimit. Native fork resumes avoid redundant transcript recaps where supported.",
      },
      {
        id: "pi-cursor-antigravity",
        title: "Better follow-ups, background work and provider status",
        description:
          "Pi queues mid-turn messages, Cursor Task calls appear as active subagents, and Antigravity background commands survive its Stop hook.",
        details:
          "Pi retryable errors become inline warnings without losing the active turn or autonomous goal; End task cancels backoff, prompt/stop races settle, and extension status stays out of tool rows. Cursor quiet subagents remain Working. Antigravity preserves final print output, terminal results and command lifecycle while reconciling delayed and duplicate hooks. OpenCode normalizes equivalent workspace/server identities to avoid duplicate warm servers.",
      },
      {
        id: "models-automations",
        title: "Updated model names and exact automation targets",
        description:
          "GPT-6 Astra becomes the Codex default, and agent-authored automations can select an exact provider and model.",
        details:
          "Astra supports Low, Medium, High, Extra High, Max and Ultra effort with Medium as its default. Model display names are consistent without rewriting executable IDs. Standalone and dedicated automations validate explicit provider/model/options against the target workspace, can be created disabled, expose the chosen model, and preserve omitted settings on update.",
      },
      {
        id: "transcript-order",
        title: "A steadier transcript while work is in progress",
        description:
          "Message arrival and layout changes have separate scroll signals, and late activity keeps its chronological place.",
        details:
          "Tool-only activity no longer prolongs message-follow holds. Context compaction has a progress row and icon, and session restart/context-loss markers explain recovery in plain language. Duplicate approval responses and journal acknowledgement retries reconcile without stale handlers or duplicated buffered output. Completion text survives missing projected detail.",
      },
      {
        id: "simulator-images-math",
        title: "Fix simulator previews, images, math and workspace links",
        description:
          "The simulator no longer stays Connecting after its first frame, and chat screenshots recover their previews and downloads.",
        details:
          "Authenticated per-file grants renew when needed without background polling. Inspected input images stay separate from generated outputs. Bracketed display math, numeric inline formulas and literal dollar signs before links render correctly. Windows workspace directory links open through Explorer, and malformed theme share strings show a readable validation error.",
      },
      {
        id: "desktop-lifetime",
        title: "Stop the backend when its desktop owner exits",
        description:
          "The backend observes its owning Electron process and runs normal cleanup when that parent disappears.",
        details:
          "A bounded watchdog terminates a backend whose finalizer hangs, while command-line stdin behavior is preserved. Provider startup failures retain cleanup ownership, failed idle teardown can retry, and deleted host/dock terminals dispose their runtimes. These changes are covered by source and subprocess tests; release packaging is verified separately.",
      },
      {
        id: "visual-polish",
        title: "More consistent menus, glass and message surfaces",
        description:
          "Refined sidebar translucency, selected rows, message corners and softer surface borders in both themes.",
        details:
          "Final message spacing is more compact, notification surfaces are more consistent, toast actions use font-matched ghost buttons, and native macOS context-menu icons have the correct size. Picker controls use your configured typography, selection labels fit, and the sidebar trigger uses the shared PanelLeft icon.",
      },
      {
        id: "transcript-marker-removal",
        title: "Saved transcript highlights and underlines are removed",
        description:
          "The old marker controls and their stored annotation payloads are removed in this update.",
        details:
          "The migration preserves event identity, ordering and replay continuity while deleting saved highlight/underline data. Message history, pins and notes are preserved. Text selection now focuses on sending useful context into a chat or side chat.",
      },
      {
        id: "build-and-maintenance",
        title: "More focused CI work and a smaller ChatView module",
        description:
          "Server and browser tests are partitioned around their slowest work, while ChatView responsibilities move into focused modules.",
        details:
          "The local ChatView test critical path fell from 214.01 to 161.30 seconds (24.6%) and workflow jobs fell from 17 to 16; a whole hosted-CI speedup remains unverified. Windows reinstalls node_modules from the Bun cache for reliable dependency resolution. ChatView shrank from 12,932 to 5,868 lines, which is a maintainability result. Typecheck documentation now clarifies prior benchmark methodology; those earlier compiler gains are not new in 0.8.4.",
      },
    ],
  },
  {
    version: "0.8.3",
    date: "Sep 6",
    features: [
      {
        id: "packaged-provider-fix",
        title: "Fix provider startup after the 0.8.2 update",
        description:
          "The desktop app now includes the missing dependency that could prevent ACP providers from starting.",
        details:
          "Fixes the Cannot find package 'zod' error in the packaged app. Release verification now loads provider SDKs and other lazy runtime dependencies from the packaged application before publication.",
      },
      {
        id: "remember-diff-layout",
        title: "Remember your preferred diff layout",
        description:
          "Your Split or Stacked diff choice stays selected when you close and reopen the panel.",
        details:
          "The diff layout is saved locally and restored across panel remounts and app restarts. Split remains the default when no preference has been saved.",
      },
    ],
  },
  {
    version: "0.8.2",
    date: "Sep 6",
    features: [
      {
        id: "concurrent-streaming",
        title: "Smoother conversations while other tasks run",
        description:
          "Streaming code blocks keep their state, and background conversations trigger less rendering work.",
        details:
          "In the checked-in production component benchmark with five concurrent streams and one visible code message, total Chromium CPU time fell from 3.597 to 2.858 seconds (20.5%), renderer CPU from 3.196 to 2.187 seconds (31.6%), and frame-interval p95 from 25.0 to 9.6 ms. With ten streams, renderer CPU fell 20.7% and frame-interval p95 reached 9.7 ms. Unchanged code blocks remounted zero times instead of 60; the closed automation hook rendered zero times instead of 120. These short synthetic component samples exclude the complete Electron app and real providers.",
      },
      {
        id: "faster-diffs-and-tool-output",
        title: "Less waiting for large diffs and tool output",
        description:
          "Natural file sorting, read summaries, and tool-output parsing do less repeated work.",
        details:
          "Isolated production-function benchmarks reduced sorting 2,048 file paths from 36.45 to 2.59 ms (92.9%) and tree construction from 18.89 to 1.91 ms (89.9%). A normal 24 KB multiline work log improved 38%; a deliberately adverse whitespace-heavy case dropped from 2,287 ms to 0.053 ms. Counting a 2,000-line read summary improved 57.9%. Ordering, raw content, indentation, and exit codes are preserved. These are operation timings, not whole-app speedup percentages.",
      },
      {
        id: "diagnostics-and-turn-start",
        title: "Cheaper diagnostics and conversation preparation",
        description:
          "Large browser-log reads and selecting previous messages avoid repeated serialization and text normalization.",
        details:
          "Reading 200 large browser-log entries fell from 80.06 to 0.964 ms (98.8%), returning the same bounded result. Selecting prior messages from 2,000 messages of 2 KiB each fell from 1.833 to 0.0195 ms (98.9%). Turn scheduling also wakes when a blocking claim settles, and startup diagnostics expose phase durations. The percentages describe isolated measured operations.",
      },
      {
        id: "scroll-and-status",
        title: "Keep your place during live output",
        description:
          "Scrolling up stays under your control, and provider status better reflects what is actually happening.",
        details:
          "Tool activity, buffering, and reconnects no longer masquerade as live assistant text for scroll following. First-send transitions avoid an empty-home flash, elapsed durations remain stable, read conversations stay read after restart, and orchestrator approval cards are restored. Routine Codex startup messages no longer clutter the transcript; actual errors stay visible.",
      },
      {
        id: "live-file-previews",
        title: "See file changes without reopening the viewer",
        description: "Open file previews and diffs revalidate when workspace files change.",
        details:
          "Text, image, and PDF previews refresh through project file-change subscriptions, while dirty text edits remain protected. Rendered Markdown selections now offer Add to chat, and compaction tool rows have a dedicated icon. Chat card seams are softer.",
      },
      {
        id: "rename-and-preferences",
        title: "Rename tasks directly from the composer",
        description:
          "Use /rename with a title, or let Synara generate a title from the conversation.",
        details:
          "/rename My task sets the title directly. Bare /rename generates a title once the task has conversation context, preserving a newer title if another rename wins the race. New chats restore the last-used model and options, and expanded or collapsed sidebar projects stay that way across restarts.",
      },
      {
        id: "simulator-focus",
        title: "Keep simulator activity with its task",
        description:
          "Background simulator work no longer takes focus from the conversation you are using.",
        details:
          "The Automatically open simulator setting lets you disable mirrored-pane auto-opening while continuing to use Simulator.app. Manual opening remains available, and manually closing the pane is respected. Deferred open requests remain associated with their owning task.",
      },
      {
        id: "model-discovery",
        title: "More reliable model lists across providers",
        description:
          "Model discovery shares cached results, bounds retries, and makes failures visible instead of silently falling back.",
        details:
          "Active model selection takes priority over background prefetch. Server discovery deduplicates concurrent requests and isolates catalogs by project and runtime. Pi discovers executable OpenRouter models using native authentication, refreshes OpenCode Zen models with the right protocols and capabilities, and updates its SDK for GLM 5.3 Flash and GPT-6 Astra. Factory Droid usage can read Factory credentials, including supported secure storage.",
      },
      {
        id: "claude-context-and-gateway",
        title: "Let Claude Code choose automatic compaction",
        description: "Auto (Claude Code) is distinct from explicit 200k and 1M overrides.",
        details:
          "Automatic mode leaves compaction resolution to Claude Code; choosing 200k or 1M pins the requested window. Model switches and gateway metadata report the effective context. Claude context usage uses SDK summary mode, avoiding per-turn token-count requests. Shared harness instructions and browser tool schemas are slimmer, and Pi/OpenCode gateway calls accept the corrected schemas.",
      },
      {
        id: "provider-and-git-recovery",
        title: "Recover stalled providers and noisy Git refreshes",
        description:
          "Devin recovery, Windows launches, and checkpoint capture handle more failure cases.",
        details:
          "Stale Devin sessions recover before dispatch, and wedged children can be restarted instead of leaving turns waiting for the full idle budget. Windows Cursor and Devin detection accepts their launch shims; Effect child processes stay hidden and process snapshots accept PID zero. Failed Git remote refreshes back off. A task that initializes a Git repository no longer reports the absent pre-initialization baseline as a capture failure.",
      },
      {
        id: "development-and-site",
        title: "Faster development checks and less idle website work",
        description:
          "Bun 1.4.2 and TypeScript 7 are now the default toolchain, with more parallel CI checks.",
        details:
          "On the recorded seven-workspace comparison using Bun 1.4.2, median typechecking fell from 56.339 to 12.528 seconds cold (77.8%) and from 12.451 to 3.170 seconds incrementally (74.5%). The legacy checker remains available because one Effect barrel-import diagnostic is not covered by the native checker. The website now lives in the monorepo, and its theme synchronization stops an idle observer loop: 427\u2013430 callbacks per 1.1 seconds fell to zero in the isolated browser probe. CI shards unit and browser tests and caches dependency installation; no CI speedup percentage is claimed.",
      },
    ],
  },
  {
    version: "0.8.1",
    date: "Sep 2",
    features: [
      {
        id: "claude-fable-5-1",
        title: "Use Claude Fable 5.1 across Claude and Pi",
        description:
          "Claude Fable 5.1 is now a first-class model with the right thinking controls, aliases, context variants, and usage reporting.",
        details:
          "Synara lists Fable 5.1 at the top of the Claude catalog and repairs older Pi Anthropic catalogs so the model remains selectable there too. The plain `fable` alias now resolves to 5.1 while explicit Fable 5 selections keep working. Its always-on thinking model exposes Low through Max effort without a fast-mode lane, compatible Cursor context variants are recognized, and Claude usage surfaces now show Fable's dedicated weekly allowance from Anthropic's current scoped-limit response.",
      },
      {
        id: "large-database-startup",
        title: "Open large workspaces with less startup work",
        description:
          "Synara avoids redundant sidebar snapshots, dead-turn replay, and oversized SQLite memory budgets during launch.",
        details:
          "The browser now accepts the live shell snapshot and only falls back when one is genuinely missing, including after reconnects. The server prunes unrecoverable open-turn rows instead of replaying and logging them on every boot, stops a failed replay once, and scales SQLite cache and mmap budgets to the machine. On the measured 1.7 GB database, shell snapshot requests fell from three to one and warm server boot-to-listen time fell from 1.06 seconds to 0.53 seconds.",
      },
      {
        id: "devin-active-tool-reliability",
        title: "Keep long-running Devin tools alive",
        description:
          "Quiet but active Devin tools no longer look like abandoned turns, and malformed tool-output requests recover safely.",
        details:
          "A current in-progress tool call now receives its own one-hour idle budget instead of sharing the ordinary 30-minute turn watchdog, with stale events prevented from refreshing the active clock. Synara also normalizes Devin's unexpected boolean `get_output.block` field without weakening other ACP messages, and project creation waits for a real task before navigation so superseded routes cannot overwrite newer work.",
      },
      {
        id: "windows-process-runtime",
        title: "Run and stop providers more predictably on Windows",
        description:
          "Provider, Git, updater, voice, terminal, native Windows, and WSL process handling now share one hardened runtime boundary.",
        details:
          "Executable lookup, PATH and PATHEXT handling, `.cmd` and PowerShell launches, WSL working directories, lifecycle diagnostics, and process-tree teardown now follow one implementation. Startup failures retain a typed phase and cause, stop operations reverify process identity before escalation, migration and lock durability use platform-aware filesystem rules, and failure to prove process exit stays visible instead of being reported as success.",
      },
      {
        id: "git-writing-and-composer-polish",
        title: "Keep Git writing and project picking focused",
        description:
          "Git copy is generated only through dedicated backends, while project and composer controls share a cleaner interaction style.",
        details:
          "The Git-writing picker now includes Cursor alongside Codex, OpenCode, and Droid while excluding chat-only agents that lack a safe one-shot generation path. The composer is slightly tighter, picker capsules use consistent hover treatment, and the project reset affordance now matches the folder control without losing its highlighted reset state.",
      },
    ],
  },
  {
    version: "0.8.0",
    date: "Sep 1",
    features: [
      {
        id: "devin-acp-provider",
        title: "Work with Devin from the same Synara workspace",
        description:
          "Devin CLI joins Synara as a first-class ACP provider with its own models, commands, modes, usage, attachments, and MCP configuration.",
        details:
          "Synara can start and resume Devin ACP sessions, discover the models and slash commands exposed by the installed CLI, switch Plan mode, compact long conversations, attach files and images, pass compatible MCP servers, and show account usage. Authentication remains owned by Devin through `devin auth login` or its supported API-key environment variables, and provider capabilities are gated so unsupported active-turn steering is never implied.",
      },
      {
        id: "provider-neutral-webmcp",
        title: "Give any capable provider the live browser tools",
        description:
          "WebMCP browser tools are now provider-neutral instead of being tied to one agent runtime.",
        details:
          "Browser sessions expose the same bounded, task-owned WebMCP surface to supported providers, with consistent tool discovery, invocation, timeouts, result shaping, tab ownership, and lifecycle cleanup. This keeps browser work attached to the correct task while allowing more agents to inspect and operate the page Synara is already showing.",
      },
      {
        id: "in-thread-find",
        title: "Find anything inside a long conversation",
        description:
          "Press Cmd/Ctrl+F to search the current transcript from a compact floating panel.",
        details:
          "The search walks real transcript messages, highlights matching text, reports the active result and total count, supports previous/next navigation and keyboard shortcuts, and follows matches without confusing tool-only rows with new assistant output. Closing the panel clears the temporary highlights without changing the conversation.",
      },
      {
        id: "fast-live-conversations",
        title: "Models, sidebars, and live replies react faster",
        description:
          "A focused performance pass reduces model-loading delay, sidebar work, toggle churn, and streaming update cost.",
        details:
          "Available models are ready sooner, sidebar projections do less repeated work, visibility changes avoid unnecessary updates, and assistant text follows a simpler live-output path. Auto-scroll now responds to real transcript messages rather than buffering, reconnecting, approvals, or tool-only activity, which avoids feedback loops and unwanted jumps while work is merely pending.",
      },
      {
        id: "queued-reply-reliability",
        title: "Queued follow-ups wait, dispatch, and recover predictably",
        description:
          "Follow-ups no longer race the turn ahead of them or strand work when a task is in the background.",
        details:
          "Synara holds a queued follow-up until the previous turn has actually started, promotes work for backgrounded tasks, preserves preview contents while capacity is constrained, resumes from the durable cursor after an idle stop, and prevents duplicated streamed replies. Reconnect and settlement paths converge on the same turn instead of replaying visible text twice.",
      },
      {
        id: "migration-recovery-and-isolation",
        title: "Database upgrades fail safely and explain recovery",
        description:
          "Schema migrations now verify runtime identity, ask before risky recovery, and keep source builds isolated from installed app data.",
        details:
          "A source checkout uses its own development home by default instead of silently opening Stable or Canary state. Migration startup verifies that the launcher and database belong together, creates recoverable backups, records recovery state, and presents deliberate restore or retry choices when an upgrade cannot complete. Existing Stable, Canary, and explicit home-directory behavior remains intact.",
      },
      {
        id: "provider-control-and-context",
        title: "Provider state is controlled by the server and visible in context",
        description:
          "Settings, usage, context changes, update notices, and enabled-provider behavior now agree on what the runtime can actually do.",
        details:
          "Disabling a provider now prevents server lifecycle execution instead of only hiding it in the interface. Usage is available for every enabled provider Synara can verify, provider-driven context changes appear in the conversation, routine lifecycle hooks stay out of the transcript, and update notices recover when availability checks overlap or temporarily fail.",
      },
      {
        id: "durable-sidechat-panes",
        title: "Side chats keep their place and relationship",
        description:
          "Parent-linked side chats now survive refreshes and expiry without losing the pane you were working in.",
        details:
          "Side-chat leases and parent relationships are stored durably, docked panes restore against the correct task, and archiving or unarchiving no longer discards an active lease. Expired transient state is reclaimed without confusing a regular child task for a disposable side chat.",
      },
      {
        id: "custom-sidebar-navigation",
        title: "Arrange the sidebar around your workflow",
        description:
          "The main navigation groups can now be reordered and keep that order across windows and restarts.",
        details:
          "Drag the configurable sidebar destinations into the order that suits you. The preference synchronizes through shared local storage, tolerates additions and older saved values, and preserves sensible defaults when stored data is incomplete or invalid.",
      },
      {
        id: "file-actions-and-previews",
        title: "Files open, reveal, copy, and preview more reliably",
        description:
          "Edited-file cards and workspace references have clearer actions and better path handling.",
        details:
          "macOS users can reveal a file in Finder, every platform can copy its path, and Open actions are separated from file management. Missing relative references no longer become misleading chips, valid absolute paths render as badges, dot-prefixed images and attachments are accepted, preview contents survive constrained queues, and numeric PDF destinations resolve to the intended page.",
      },
      {
        id: "kilo-to-opencode-migration",
        title: "Kilo Code data moves safely to OpenCode",
        description:
          "The retired Kilo Code provider has been removed, with existing Kilo tasks and preferences migrated to OpenCode.",
        details:
          "The database migration preserves provider sessions and task history while translating the provider kind. Follow-up compatibility handling also moves favorite providers and saved editor-tab state, so older installations do not retain broken Kilo selections after upgrading.",
      },
      {
        id: "git-terminal-and-thread-correctness",
        title: "Git, terminal shortcuts, and task metadata stay attached",
        description:
          "Pull-request attribution, creation time, terminal numbering, and final replies now resolve against the correct task.",
        details:
          "Pull requests are attributed to the owning thread rather than a neighboring checkout, created-at ordering remains stable, numbered terminal shortcuts select the intended tab, and the final assistant response remains self-contained after segmented or folded output. Factory Droid can also generate Git commit and pull-request text through the shared action flow.",
      },
      {
        id: "security-boundary-hardening",
        title: "Paths, networks, payloads, and credentials fail closed",
        description:
          "A broad boundary audit closes prototype, path, byte-limit, loopback, retry, and temporary-credential edge cases.",
        details:
          "Untrusted object keys cannot mutate prototypes, Windows drive-relative paths are rejected while drive roots remain valid, UTF-8 limits count bytes without splitting characters, IPv4-mapped addresses cannot bypass network policy, Retry-After values are validated and bounded, empty streamed chunks settle correctly at limits, and provider credential files use isolated temporary locations.",
      },
      {
        id: "platform-update-safety",
        title: "Desktop updates and platform paths are safer",
        description:
          "Electron, backend shutdown, Windows home paths, and source-launch identity received release-focused fixes.",
        details:
          "Electron is upgraded to 43.4.1 to include the fix for CVE-2026-70608. POSIX desktop updates now shut the backend down gracefully before replacement, Windows home paths abbreviate consistently, and source validation uses the working directory only when no stronger launcher digest is available.",
      },
      {
        id: "provider-lifecycle-integrity",
        title: "Provider resumes, compaction, and versions keep their identity",
        description:
          "Replay gates and exact provider metadata prevent stale lifecycle work from appearing as new activity.",
        details:
          "ACP load replay is suppressed until the restored session is ready, native resume is gated by the provider's real capability, Claude Auto variants match exact context limits and fail closed, compaction refreshes usage from the new boundary, long-message pagination is lossless and Unicode-safe, and prerelease provider versions retain their complete identifiers.",
      },
    ],
  },
  {
    version: "0.7.3",
    date: "Aug 21",
    features: [
      {
        id: "safe-quit-and-resume",
        title: "Quit without silently abandoning running chats",
        description:
          "Synara now shows every chat still working before the desktop app closes and can continue eligible work on the next launch.",
        details:
          "The quit dialog lists live chats and remembers whether automatic resume is enabled. When you confirm, Synara records the exact in-flight turns before interrupting them, then starts one guarded continuation per unchanged chat after restart. Completed, archived, deleted, replaced, or otherwise advanced work is skipped, and a bounded fallback still lets the app quit if the local server cannot acknowledge the resume record.",
      },
      {
        id: "floating-in-chat-browser",
        title: "Keep the browser over the conversation",
        description:
          "The task browser can now float inside the chat instead of taking over the right sidebar.",
        details:
          "The floating panel shares the task's existing browser tabs and session, opens automatically when an agent requests the browser, and can be dragged, resized from every edge, closed, or returned to the sidebar. Its bounds stay inside the visible chat surface, new tabs use the current page's context more predictably, and the hidden dock remains preview-only so one live browser guest is never driven by two surfaces.",
      },
      {
        id: "all-provider-usage",
        title: "See usage for every signed-in provider",
        description:
          "Provider usage is no longer limited to Codex and Claude; Settings and in-context meters now cover every authenticated runtime Synara can verify.",
        details:
          "Synara adds account or quota views for Antigravity, Cursor, Grok, OpenCode, and locally authenticated providers, while keeping Codex and Claude's detailed windows. Provider-specific adapters use local credentials or documented account endpoints, share cached snapshots, retain useful stale data through transient failures, apply bounded cooldowns after rate limiting, and explain when a provider exposes sign-in state but no machine-readable quota.",
      },
      {
        id: "runtime-performance-pass",
        title: "Lower CPU, GPU, memory, and Git overhead",
        description:
          "A measured performance pass cuts work in the renderer, sidebar, Git statistics, runtime-event pipeline, and idle provider discovery.",
        details:
          "Streaming updates avoid repeated full-array scans and unnecessary visual effects, Git diff statistics are aggregated in one pass, runtime-event handling performs fewer repeated traversals, sidebar spinners pause when hidden, and animated translucency costs less. The server also trims idle Codex discovery sessions sooner while extending the grace period when real requests arrive, reducing process-tree memory without interrupting active model discovery.",
      },
      {
        id: "windows-wsl-and-title-bar",
        title: "Windows and Linux workspaces feel more native",
        description:
          "WSL repositories, UNC paths, taskbar icons, and desktop chrome now behave like first-class platform paths and controls.",
        details:
          "On Windows, a project opened through \\\\wsl.localhost or \\\\wsl$ launches provider commands inside the selected distribution with a Linux cwd, while local-folder mentions and the project browser recognize UNC and Windows home paths. Runtime icon changes now refresh the shell-visible taskbar icon. Windows and Linux users can also switch between Synara's custom title bar and the system title bar from Appearance, with an explicit restart to apply the frame change.",
      },
      {
        id: "headless-server-distribution",
        title: "Run and inspect Synara without the desktop shell",
        description:
          "GitHub releases now include a versioned headless server tarball, and the CLI can verify whether a server is reachable and ready.",
        details:
          "The release pipeline builds synara-server-<version>.tar.gz from the same source and web client as the desktop release. The new `synara server status` command discovers the persisted local runtime or accepts an explicit HTTP(S) URL, verifies the runtime identity, probes `/health`, reports projection readiness, supports JSON output, and exits non-zero when the server is unreachable or not ready.",
      },
      {
        id: "cross-provider-side-chats",
        title: "Send a side chat to another provider",
        description:
          "`/side` can now target a different installed provider without moving the main conversation.",
        details:
          "Use `/side <provider> <prompt>` with a provider kind or display name. Synara validates the requested provider against the runtimes currently available to the task, removes the provider token from the child prompt, and keeps the existing guarded side-chat creation and source relationship. Omitting the provider continues to open the side chat on the current runtime.",
      },
      {
        id: "provider-runtime-correctness",
        title: "Provider turns keep their real text, tools, and children",
        description:
          "Antigravity, OpenCode, Cursor, and Grok received focused lifecycle and option fixes.",
        details:
          "Antigravity now streams tool cards, settles completed turns, routes subagents into child threads, and keeps background task turns alive instead of killing the CLI. OpenCode preserves raw streamed assistant text. Cursor no longer leaves fast mode or Grok HIGH reasoning stuck after their controls are disabled, preserves fallback model options, and Grok's effort picker follows the live CLI model ladders.",
      },
      {
        id: "diagnostic-secret-hardening",
        title: "Diagnostics reveal less and reject ambiguous input",
        description:
          "Process, provider, environment, URL, and fixture diagnostics now apply a broader fail-closed credential policy.",
        details:
          "Synara redacts quoted, wrapped, truncated, serialized, reordered, compact, URL-embedded, and shell-composed secret forms; bounds sanitizer traversal; preserves safe numeric diagnostic tokens; and keeps OpenAI credentials out of restricted provider children. Duplicate Origin headers, off-origin WebSocket token injection, high-water cursor violations, unterminated credentials, and ambiguous command substitutions are rejected instead of being interpreted optimistically.",
      },
      {
        id: "workspace-and-landing-flow",
        title: "Find files and start work with fewer corrective clicks",
        description:
          "Workspace search ranks and presents results more clearly, while project scripts are available again from the empty landing view.",
        details:
          "File search now emphasizes fuzzy matches, keeps the most useful parent path visible, limits mounted rows, debounces server work, and opens directories directly in Explorer. The landing composer and project controls share a flatter, more consistent visual treatment, muted labels and disclosure contrast are normalized, and project script shortcuts remain accessible before a chat exists.",
      },
      {
        id: "approval-worktree-and-route-safety",
        title: "Repeated actions and restored state converge safely",
        description:
          "Approvals, managed worktrees, feature flags, and route restoration now have stronger replay and ownership fences.",
        details:
          "Duplicate approval responses are rejected durably at the serialized decider. Permanent deletion reclaims only Synara-owned managed worktrees and preserves unowned paths. Malformed cached feature flags reset instead of leaving stale values, route restoration ignores snapshots from superseded refreshes, and large projection repair stops thrashing when the state is already being repaired.",
      },
      {
        id: "stream-and-path-integrity",
        title: "Text, paths, attachments, and origins survive edge cases",
        description:
          "Several low-level boundaries now preserve exact data instead of corrupting, truncating, or misclassifying it.",
        details:
          "Process output and bounded runtime text preserve UTF-8 characters split across chunks, multi-dot attachments keep their final extension, Windows workspace comparisons ignore case, Codex prerelease versions retain every hyphenated segment, malformed Claude auth JSON fails closed, missing provider commands are classified consistently, and duplicate HTTP Origin headers are refused.",
      },
      {
        id: "desktop-and-simulator-compatibility",
        title: "Desktop replies and simulator support recover more cleanly",
        description:
          "Background completions appear without reloads, terminal fences settle at the right reply, and Xcode 27 beta remains usable.",
        details:
          "The web client keeps a completed assistant reply attached to its terminal fence until the final post-settle text arrives, including work that finishes in the background. Xcode 27 beta's relocated SimulatorKit framework is discovered by the iOS device helper, and browser navigation guidance now accurately distinguishes supported localhost and file behavior from genuinely blocked destinations.",
      },
      {
        id: "interface-polish-and-model-pickers",
        title: "A calmer shell with clearer model choices",
        description:
          "Sidebar surfaces, the landing composer, quit confirmation, and provider pickers received a cohesive visual and interaction pass.",
        details:
          "Translucent surfaces have fewer seams and better light/dark contrast, the quit dialog now matches the command palette, and empty-landing controls sit flush with the composer. Claude models sort by their live catalogue order, picker menus have more room for full names, and provider metadata is enforced exhaustively so new runtimes cannot silently miss required UI descriptions.",
      },
    ],
  },
  {
    version: "0.7.2",
    date: "Aug 15",
    features: [
      {
        id: "ios-simulator-pane",
        title: "Build and test iOS apps beside the conversation",
        description:
          "The new iOS Simulator pane gives you and supported agents one live, interactive device surface inside Synara.",
        details:
          "On macOS, Synara can boot and attach simulators, stream their display, install and launch apps, tap, swipe, type, press hardware controls, save screenshots, record the view, and inspect accessibility elements. The source-shipped helper compiles with your selected Xcode, runs in a constrained sandbox, drops slow frames instead of blocking RPC traffic, and reclaims Synara-owned devices after crashes.",
      },
      {
        id: "persistent-autonomous-goals",
        title: "Give a thread a goal and let it keep going",
        description:
          "Persistent goals stay visible, timed, and active across turns, with pause, resume, achievement, and recovery controls.",
        details:
          "Use /goal or the stacked composer panel to set an objective. Synara carries it through provider turns, restarts, retries, and subagent steering, records completed goals, and can automatically start the next continuation after clean completion. Queued user work, approvals, Plan mode, interrupts, failures, timeouts, and repeated blockers all have explicit priority and pause rules so autonomy does not become an uncontrolled loop.",
      },
      {
        id: "stacked-pull-requests",
        title: "See and manage the whole pull-request stack",
        description:
          "Pull-request rows and details now understand stack position, order, readiness, navigation, and merge outcomes.",
        details:
          "Stack badges show where each PR sits, the detail view opens an ordered navigator, and merge copy accounts for drafts, conflicts, and incomplete stack data. Synara uses GitHub's asynchronous merge path when available, falls back safely where needed, and refreshes repository-wide PR state after a stack mutation.",
      },
      {
        id: "evidence-first-debug-mode",
        title: "Debug with an evidence-first workflow",
        description:
          "A new Debug mode guides the selected agent through observe, reproduce, investigate, fix, and verify.",
        details:
          "Debug is available from the mode menu and /debug, persists across drafts, turns, forks, handoffs, queues, and restarts, and keeps the current runtime permissions. It budgets its instructions across providers, asks structured reproduction questions where supported, and explicitly prevents unverified success claims or invisible assumptions about external state.",
      },
      {
        id: "workspace-file-and-code-search",
        title: "Search files and code across the workspace",
        description:
          "Open files by name with Cmd/Ctrl+P or search matching source lines with Cmd/Ctrl+Shift+F.",
        details:
          "The new command palette ranks file-name matches and provides bounded, grep-style content results with path, line number, and matching text. Search respects the workspace index and ignored files, skips binary content, stays scoped to the active project, and opens the selected result in the right-dock file pane.",
      },
      {
        id: "universal-native-forks",
        title: "Fork from the exact message across more providers",
        description:
          "Message-level forks now preserve their source visually and use native provider forks wherever the runtime supports them.",
        details:
          "Claude, Cursor, Droid, Grok, and OpenCode join Codex with centralized capability checks, timeouts, cleanup, cursor handling, and in-flight-turn protection. A source divider links back to the original conversation, turn counts and resumability metadata survive, and retained transcript reconstruction remains the safe fallback when native forking is unavailable.",
      },
      {
        id: "automation-failure-controls",
        title: "Automations explain failures and stop on your terms",
        description:
          "Choose how many consecutive failures an automation should tolerate, or let it keep retrying indefinitely.",
        details:
          "Failure counts, disable reasons, and timestamps are now durable; a successful run resets the count, hitting the threshold requires an explicit re-enable, and manual reruns keep the evidence intact. Inline creation and editing fields, clearer risk confirmation, optimistic concurrency, and visible disabled-state explanations make the policy easier to understand and safer to change.",
      },
      {
        id: "large-history-and-streaming-performance",
        title: "Large histories start faster and live output does less work",
        description:
          "Projector replay and the visible streaming pipeline received a measured performance pass.",
        details:
          "SQLite replay now keeps its primary-key range scan and uses bounded cache and memory-map settings; on the documented 2.9 GB fixture, a lagging replay fell from several minutes to about 24 seconds. Streaming text commits are batched, bottom-follow keys stay stable, layout reads and scroll work are coalesced, store selectors are narrower, and a production-path benchmark now covers the complete event-to-transcript pipeline.",
      },
      {
        id: "truthful-provider-activity",
        title: "Provider activity stays visible even when it is unfamiliar",
        description:
          "Oversized and previously unmapped runtime events no longer disappear or quarantine an otherwise healthy session.",
        details:
          "Large event payloads are bounded and truncated while retaining their diagnostic meaning, unknown events surface through a safe fallback row, stale-generation terminal events settle the owning turn, and OpenCode tool titles and lifecycle detail parsing are normalized before persistence.",
      },
      {
        id: "ordered-transcript-progress",
        title: "Transcript progress reads in the order it happened",
        description:
          "Assistant text, tools, reasoning, task progress, change summaries, and footer actions now form a clearer sequence.",
        details:
          "Text segments interleave with tool rows using provider event order, compacted reasoning stays anchored to its first update, repeated task-list updates collapse into one progressing row, the turn changes card appears before footer actions, and streamed text no longer repeatedly re-arms bottom-stick or redundant highlight scrolling.",
      },
      {
        id: "safer-drafts-branches-and-git-actions",
        title: "Drafts, branches, diffs, and Git actions keep their context",
        description:
          "Switching tasks or repositories is less likely to lose a draft, branch, diff selection, or action explanation.",
        details:
          "New-chat drafts survive thread switches, local branches remain attached during resume, branch mismatches settle before send, Pull appears when upstream is ahead, Git diff previews follow the selected file, worktree cancellation stays durable, and the shared commit/push/PR dialog keeps disabled reasons while presenting more direct primary actions.",
      },
      {
        id: "provider-model-and-usage-resilience",
        title: "Model and usage discovery fails smaller",
        description:
          "One malformed model or very large local Codex archive no longer destabilizes an entire catalogue or usage refresh.",
        details:
          "Synara isolates invalid descriptors, warms every available provider catalogue for new threads, shows installed providers, exposes Pi's maximum thinking level, and turns unknown rate-limit windows into readable labels. Codex usage scans now read archives backward in bounded 64 KiB chunks and skip oversized records without loading entire session files into memory.",
      },
      {
        id: "adjustable-chat-and-file-actions",
        title: "Tune the reading width and act on file links",
        description:
          "Choose a focused, standard, or wide chat column and use context actions directly from file references.",
        details:
          "Chat width is persisted as a visual preference, while Markdown file links can copy their path, open in Synara, or reveal supported workspace references. File and snippet search use the same direct-to-file workflow for a more consistent navigation path.",
      },
      {
        id: "desktop-platform-polish",
        title: "Desktop behavior is more native across macOS and Windows",
        description:
          "Dock and taskbar icons, terminal startup, updater shutdown, timestamps, and action glyphs received a platform-focused pass.",
        details:
          "macOS can follow appearance with a dark dock icon, Windows refreshes its taskbar icon after runtime changes and starts Bun PTYs reliably, updater failures no longer erase quit intent, and message metadata now adds day or date context when a time alone would be ambiguous. Sidebar and turn-action icons were simplified and aligned.",
      },
      {
        id: "replay-and-queue-recovery",
        title: "Interrupted and replayed work converges more reliably",
        description:
          "Queue promotion, snapshot replay, terminal settlement, and goal recovery now preserve durable ordering through restarts and races.",
        details:
          "Queued turns can be promoted replay-safely, stalled projection cursors escape permanent resnapshot loops, superseded projections retain retry backoff, terminal sessions can retry eligible goals, and pause or blocked transitions fence automatic continuation before user interrupts or newer work can be overtaken.",
      },
      {
        id: "release-pipeline-hardening",
        title: "Release publication has stricter, clearer gates",
        description:
          "The release workflow now uses least-privilege permissions, clean-lane checks, deterministic Windows setup, and scoped unsigned exceptions.",
        details:
          "Publication policy is explicit about when a release can proceed, Windows dependency installation is stabilized, and an unsigned Windows build must still pass packaging, provenance, startup smoke, and artifact-upload checks under an exact version-scoped exception.",
      },
    ],
  },
  {
    version: "0.7.1",
    date: "Aug 9",
    features: [
      {
        id: "startup-reconnect-recovery",
        title: "Large histories start and reconnect without a fixed deadline",
        description:
          "Synara now keeps waiting for a healthy backend and recovers late connections instead of giving up while a large history is still loading.",
        details:
          "Desktop readiness is cancellable but no longer capped by a fixed timeout, WebSocket reconnects use bounded backoff, and orchestration replay filters irrelevant events before decoding them. Startup, resume, and late-event handling now converge without turning a slow database into a false failure.",
      },
      {
        id: "live-git-and-pr-state",
        title: "Branches and pull requests stay in sync while agents work",
        description:
          "Task metadata now follows branch, worktree, push, and pull-request changes as they happen.",
        details:
          "A dedicated Git metadata reactor propagates mid-turn repository changes, recognizes task branches and pull requests more reliably, and repairs stale merged-PR badges. Refresh work is serialized and coalesced so commit, push, and PR actions are not blocked by competing background reads.",
      },
      {
        id: "complete-pr-creation",
        title: "Create PR can finish the whole publishing flow",
        description:
          "The PR dialog can commit the intended changes, push the branch, and open the pull request as one guided action.",
        details:
          "The flow has clearer draft and ready-for-review actions, safer branch and upstream handling, progress-aware controls, and refresh behavior that detaches after the terminal Git action succeeds instead of leaving the UI stuck while metadata catches up.",
      },
      {
        id: "editable-explorer",
        title: "Edit and save files directly from Explorer",
        description:
          "Workspace previews are now useful for small code and text edits without leaving Synara.",
        details:
          "Explorer file previews support editing, dirty-state tracking, guarded saves, clearer breadcrumbs, and safer path validation. Image overlays and preview layering were also corrected so file inspection remains usable beside the native browser and docked tools.",
      },
      {
        id: "provider-usage-cache",
        title: "Usage limits load faster and survive transient failures",
        description:
          "Provider usage is fetched once on the server and shared consistently across the sidebar and Settings.",
        details:
          "Claude and Codex credential refresh, keychain fallback, request joining, identity-scoped caching, throttling, and stale-but-healthy snapshot retention were hardened. A temporary provider or network failure no longer wipes a previously verified usage view.",
      },
      {
        id: "provider-session-reliability",
        title: "Provider sessions recover from more real-world failures",
        description:
          "Codex, Claude, OpenCode, Grok, Kilo, Antigravity, and ACP sessions now settle and resume more predictably.",
        details:
          "This release adds focused recovery for transient Grok storage and Kilo credential failures, OpenCode host-policy reinjection and Windows launching, Antigravity cancellation, AskUserQuestion replies, handoff eligibility, inline API keys, model discovery, and late terminal events.",
      },
      {
        id: "calmer-live-transcript",
        title: "Long and streaming conversations do less unnecessary work",
        description:
          "Live output remains visible while background polling, subscriptions, and timeline layout are more selective.",
        details:
          "Runtime polling adapts to activity, thread subscriptions are retained only where needed, replay avoids duplicate persistence, and timeline rows guard against painted overlap. Loading and Working labels now follow the real send and stream lifecycle instead of sticking after acknowledgements are lost or a live turn is taken over.",
      },
      {
        id: "worktree-controls-and-forks",
        title: "Worktree setup is visible, cancellable, and easier to recover",
        description:
          "See setup progress, cancel before dispatch, or open a local checkout when that is the better path.",
        details:
          "Automatic branch creation and attachment were restored, setup races were closed, worktree activity is easier to identify, and imported Codex history can now create a real fork while preserving the source relationship. The configured Git model is also used when naming new worktree branches.",
      },
      {
        id: "appearance-personalization",
        title: "Choose the desktop icon and preview themes visually",
        description:
          "Settings now includes native-style app icon choices and a compact theme mockup picker.",
        details:
          "Desktop icon selection persists through renderer startup and updates the packaged macOS presentation. Theme, shortcut, sidebar, composer glass, and translucent surface layouts were tightened, including production-safe backdrop filtering and better fallbacks where native transparency is unavailable.",
      },
      {
        id: "faster-project-and-keyboard-workflows",
        title: "Project and keyboard workflows need fewer corrective clicks",
        description:
          "Project search focuses immediately, and terminal and side-chat shortcuts behave more predictably.",
        details:
          "The shared project picker keeps its existing shell while focusing its search field on open. Conditional shortcut edits, keybinding capture, side-chat terminal exits, and shortcut settings were hardened so platform-specific combinations do not silently replace unrelated bindings.",
      },
      {
        id: "clearer-feedback-and-release-history",
        title: "Errors, confirmations, and release notes are easier to find",
        description:
          "Task errors now appear as toasts, routine notices remain visible longer, and past releases are available from Help.",
        details:
          "Shared toast providers now default to a 10-second dismissal while preserving explicitly persistent notices. Error banners moved into the common toast path, copying the active task ID has a dedicated shortcut, and the sidebar Help menu now opens the complete in-app release history.",
      },
      {
        id: "cross-platform-rendering-fixes",
        title: "Windows, Markdown, images, and pull-request views are sturdier",
        description:
          "Several small but disruptive platform and rendering failures have been removed.",
        details:
          "Windows OpenCode shim spawning and terminal activity detection were corrected, malformed GitHub-flavored Markdown tables are repaired before rendering, image overlays stack above the browser correctly, PR comments parse more consistently, and diff statistics can use an optional red/green presentation.",
      },
    ],
  },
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
  {
    version: "0.6.7",
    date: "Aug 5",
    features: [
      {
        id: "github-project-import",
        title: "Start directly from a GitHub repository",
        description:
          "Create a project from a GitHub URL or repository name and let Synara prepare the local checkout for you.",
        details:
          "The new GitHub source in the project dialog validates repository and folder names, uses your GitHub CLI access, reports clone progress, reuses compatible checkouts, and recovers safely from cancellation or a failed registration without leaving an ambiguous project behind.",
      },
      {
        id: "stable-side-chats",
        title: "Side chats stay focused and dependable",
        description:
          "Opening a side chat is more reliable, and moving between its tab, dock, and source task keeps the right conversation in view.",
        details:
          "Side-chat creation now has one shared path with prompt deduplication, safer snapshot retention, and clearer recovery when activation races the new task. Dock navigation and tab presentation were simplified, while temporary user messages keep a distinct dashed treatment until the task becomes permanent.",
      },
      {
        id: "runtime-recovery",
        title: "Interrupted work settles more cleanly",
        description:
          "Tasks are less likely to remain stuck or replay the wrong command after a provider restart, delayed event, or partial failure.",
        details:
          "Unreplayable runtime commands are quarantined instead of being dispatched again, terminal provider events reconcile against durable turn state, pending interactions settle against the owning request, and stale lifecycle updates are fenced before they can overwrite newer task state.",
      },
      {
        id: "terminal-routing-and-exit",
        title: "Terminal context goes to the right chat",
        description:
          "Add to chat now targets the composer beside the terminal you used, and a normal shell exit closes only that finished tab.",
        details:
          "Terminal selection actions use a scoped composer registry across the drawer and right dock. Naturally exited sessions clear their activity without a destructive-close prompt, placeholder cleanup, or a duplicate fallback exit command, while live tabs remain untouched.",
      },
      {
        id: "durable-previews-and-subscriptions",
        title: "Open work stays visible with less background churn",
        description:
          "File previews and task details now survive more project-path changes while inactive conversations consume less subscription work.",
        details:
          "Image, PDF, and workspace previews can relocate safe out-of-root references back into the active project, visible transcript state is retained through overlapping refreshes, and thread-detail subscriptions are narrowed to the conversations that actually need live detail.",
      },
      {
        id: "attention-aware-notifications",
        title: "Notifications respect where your attention is",
        description:
          "Completion alerts stay quiet while Synara is in front of you, and provider update notices refresh more reliably when you return.",
        details:
          "Foreground detection now includes the native browser pane, toast visibility follows side-chat dock and split routes, and provider update checks retry on focus with fresher scheduling so stale availability does not linger in the sidebar.",
      },
    ],
  },
  {
    version: "0.6.6",
    date: "Aug 4",
    features: [
      {
        id: "browser-annotation-rebuild",
        title: "Point at exactly what should change",
        description:
          "The visible-browser annotation tool can now inspect page elements and keeps your markers stable while you navigate and refine a request.",
        details:
          "Element inspection captures clearer geometry and presentation context, markers survive hash navigation and compatible document-key changes, and collapsed or invalid targets are handled safely. The overlay, inspector radii, annotation action, and review labels were polished so selecting and sending precise page feedback feels more dependable.",
      },
      {
        id: "faster-reliable-mic-mode",
        title: "Mic mode starts faster and stops cleanly",
        description:
          "Voice capture now does less work on the main thread, warms the transcription path earlier, and behaves predictably when you stop or cancel.",
        details:
          "Recording uses a streamlined encoding path with measured performance coverage, safer startup and shutdown races, guarded authentication and upload admission, and a clearer send-style stop control. Cancel now discards the recording, while fallback transcription remains available when the preferred path cannot be used.",
      },
      {
        id: "reliable-human-interactions",
        title: "Approvals and questions settle once",
        description:
          "Permission prompts and other requests for your input are less likely to linger, reappear, or acknowledge the wrong task.",
        details:
          "Human interactions are now fenced to the owning provider request and turn across Claude and OpenCode. Resolved guards remain resolved, stale cross-turn requests are ignored, retryable interactions stay visible, and OpenCode permission replies wait for a real acknowledgement before Synara clears them.",
      },
      {
        id: "provider-skills-and-models",
        title: "Installed skills and favourite models stay discoverable",
        description:
          "Synara now finds installed Claude plugin skills and keeps similarly named favourite models tied to the correct provider.",
        details:
          "Claude plugin discovery respects install precedence and Windows path boundaries. Model metadata from Pi extensions is normalized without losing resolvable identities, favourite entries distinguish providers, and model-cost context remains accessible in the picker.",
      },
      {
        id: "smoother-chat-arrivals",
        title: "New messages arrive with less visual churn",
        description:
          "Opening a conversation is bounded even when deferred work stalls, and a sent message now glides to its reading anchor instead of teleporting.",
        details:
          "Deferred chat mounting has a tested maximum delay. Transcript anchoring uses one monotonic animation clock and a fixed ease-out path, preserves the common non-virtualized route, refreshes recent activity more reliably, and avoids measurement or sidebar updates turning into scroll feedback.",
      },
      {
        id: "accurate-completion-signals",
        title: "Completion alerts mean the task really completed",
        description:
          "Synara no longer treats interrupted or errored work as a successful completion or repeats an alert as timestamps change.",
        details:
          "Completion identity is now tied to the turn rather than mutable session fields, stale snapshots cannot settle the active turn, and notification deduplication remains stable as status projections converge.",
      },
    ],
  },
  {
    version: "0.6.5",
    date: "Aug 2",
    features: [
      {
        id: "sidebar-activity-inbox",
        title: "See what needs attention from one Activity view",
        description:
          "Switch the sidebar to a compact task inbox that keeps running work, input requests, failures, and recently finished tasks easy to scan.",
        details:
          "Activity groups tasks by urgency and recency, keeps important pinned work visible, supports project-scoped filtering, and opens new chats in the latest relevant project. Status indicators settle predictably, stale filters recover to all projects, and the selected view stays in sync across tabs.",
      },
      {
        id: "reliable-task-lifecycle",
        title: "Tasks settle and recover more reliably",
        description:
          "Conversation state now stays closer to the provider's real lifecycle through starts, reconnects, handoffs, and delayed events.",
        details:
          "Session orchestration now fences more stale updates, repairs workspace metadata immediately after a worktree handoff, keeps runtime activity attributed to the correct task, and strengthens recovery when provider or projection state arrives out of order.",
      },
      {
        id: "calmer-transcript-control",
        title: "Take back scroll control instantly",
        description:
          "Touching the transcript during an automatic jump now stops smooth scrolling at the current position instead of fighting your input.",
        details:
          "The transcript cancels both native and virtual-list scroll state at the visible offset, guards late tail-settle work after user takeover or task replacement, and preserves the simpler non-virtualized path for ordinary conversation sizes.",
      },
      {
        id: "safer-composer-images",
        title: "Image attachments fail more safely",
        description:
          "Large or awkward images are prepared more defensively before they enter a prompt, with clearer limits and fewer browser-worker edge cases.",
        details:
          "Composer image handling now bounds resize attempts, keeps worker communication scoped correctly, and hardens attachment intake so unsupported or oversized payloads fail predictably instead of destabilizing the draft.",
      },
      {
        id: "sidebar-and-tool-polish",
        title: "Sidebar and tool details are easier to read",
        description:
          "Surface switching, task hover cards, browser tool rows, and active states received a focused visual and accessibility pass.",
        details:
          "The sidebar surface picker has calmer styling, thread cards keep their active state while hovered, browser actions use clearer presentation, Search is located by its accessible name, and urgent or completed states stay legible in dense task lists.",
      },
    ],
  },
  {
    version: "0.6.4",
    date: "Aug 1",
    features: [
      {
        id: "visible-browser-control",
        title: "Agents can use the visible browser",
        description:
          "Let supported agents navigate and operate the same browser surface you can see, with tabs, snapshots, screenshots, input, dialogs, and workspace-safe file transfer.",
        details:
          "The browser bridge is provider-agnostic and session-scoped: it reuses Synara's visible Electron WebView, cookies, and authenticated state instead of creating a hidden browser. Agents get bounded semantic snapshots, trusted clicks, typing, key presses, scrolling, selection, dragging, waits, and page diagnostics, while navigation, target refs, timeouts, popup sign-in, uploads, and download approval boundaries stay explicit.",
      },
      {
        id: "browser-dom-annotations",
        title: "Annotate the page before you ask",
        description:
          "Select elements in the visible browser and send compact, redacted annotations with your message so an agent knows exactly what you mean.",
        details:
          "Annotations preserve bounded element role, name, text, selector, and page context, support multiple marks with a compact overflow row, survive drafts and transcript rendering, and keep exact-page affinity local. Untrusted page data is clearly separated from user instructions and document-only metadata is removed before provider injection.",
      },
      {
        id: "runtime-modes-and-autonomy",
        title: "Choose how much autonomy each run has",
        description:
          "Pick Approval required, Auto, or Full access when the selected provider and model support it, with clearer model, effort, and approval controls.",
        details:
          "Runtime mode is validated before dispatch, and automation or delegated work cannot silently escalate its privilege. Codex and Claude Code expose Auto only when capability is confirmed; unsupported or unknown capabilities fail closed to approval-required. The composer and model pickers now explain the effective mode and pending approvals more clearly.",
      },
      {
        id: "native-turn-steering",
        title: "Steer live turns without breaking the transcript",
        description:
          "Send guidance into a running Codex or Claude turn, or keep follow-ups queued, while the current task remains correctly attributed.",
        details:
          "Native steer calls travel through provider-aware command handling, runtime activity projection, and lifecycle fencing. Sent user messages, live assistant answers, child work, and terminal events stay attached to the right turn across late or replayed updates, interruptions, and provider restarts.",
      },
      {
        id: "stable-streaming-chat",
        title: "Streaming conversations stay anchored",
        description:
          "Long or fast responses no longer yank the viewport away from the point you are reading.",
        details:
          "Tail following now uses one shared anchor path across estimated and virtualized rows, sent-message reveals, and native browser end-space. New real transcript messages drive auto-follow; tool rows, buffering, measurements, and reconnect-only updates no longer impersonate user-visible message arrivals.",
      },
      {
        id: "lighter-reconnects",
        title: "Reconnects use less bandwidth and recover more state",
        description:
          "Synara negotiates one authenticated connection, compresses large traffic, and resumes thread detail from a cursor when possible.",
        details:
          "A single handshake negotiates compatibility and permessage-deflate; delta-capable subscriptions replay from safe cursors with conservative snapshot fallback; precompressed web assets and cache headers speed first loads. Hydration also reads durable projections directly, retries missing snapshots after timed-out starts, and keeps provider notification drains alive until sessions settle.",
      },
      {
        id: "right-dock-launcher",
        title: "Open workspace tools from one right dock",
        description:
          "A new launcher puts review, terminal, browser, files, side chat, and source control one click away without crowding the composer.",
        details:
          "Dock panes open at a stable half-shell split, keep live terminal state mounted when switching, and gate tools on the current project and repository. Missed draft promotions are recovered during event routing, so a message is less likely to disappear when the dock or task changes.",
      },
      {
        id: "provider-capability-clarity",
        title: "Provider choices show their real capabilities",
        description:
          "Model discovery and runtime menus stay useful across cold starts, Claude capabilities, and mixed provider sessions.",
        details:
          "Claude models can be discovered on a cold start, model and effort options use capability-aware ordering and labels, and thread hover cards expose the active provider and model context. Unknown provider update statuses no longer break self-update flows, and Antigravity returns a decision for inactive hook requests instead of launching Synara.",
      },
      {
        id: "repository-aware-git-workflows",
        title: "Git workflows explain what needs attention",
        description:
          "When a branch is behind upstream, Environment surfaces Pull before risky actions, and generated PR bodies can follow repository templates.",
        details:
          "Git action availability now uses one consistent upstream and working-tree state model. PR generation discovers applicable `.github` templates, removes boilerplate instructions, and asks the selected provider to fill the repository's own sections while preserving the fallback body when none exists.",
      },
    ],
  },
  {
    version: "0.6.3",
    date: "Jul 27",
    features: [
      {
        id: "responsive-stop-controls",
        title: "Stop stays responsive under load",
        description:
          "Interrupt and stop actions now take priority over new work, even when a busy Synara server has filled its ordinary command queue.",
        details:
          "Control, user, and background commands now use separate admission priorities while preserving reserved capacity for recovery. Provider calls and lifecycle locks are bounded too, so one wedged session cannot hold every other task hostage, and failed stop requests now surface an actionable error instead of silently leaving the UI spinning.",
      },
      {
        id: "compensating-checkpoint-reverts",
        title: "Undo can recover from a partial failure",
        description:
          "File and conversation reverts now preserve a rescue snapshot before changing your worktree and restore it if the provider rollback fails.",
        details:
          "Reverts validate checkpoints before mutation, work without a live provider session, retry their deterministic completion step, and clean up managed refs only after the operation commits. Grouped file-change cards undo newest-first, while failures identify any retained rescue ref so recovery remains explicit.",
      },
      {
        id: "durable-session-settlement",
        title: "Interrupted sessions settle cleanly",
        description:
          "Turns are less likely to remain stuck as running after terminal provider events, restarts, stale resumes, or delayed lifecycle updates.",
        details:
          "Synara retains enough turn identity to settle late Claude results, fences stale lifecycle generations, reconciles durable provider commands and runtime events, and aligns Codex, Claude, Cursor, and ACP session ownership through start, stop, reconnect, and restart boundaries.",
      },
      {
        id: "safe-follow-up-queues",
        title: "Follow-ups no longer disappear into stale queues",
        description:
          "A thread that looks busy but has no real active turn keeps the composer available instead of accepting a message that cannot be dispatched.",
        details:
          "Queue draining now requires a queueable live turn, the transcript keeps the newest answer open while terminal state converges, and visible stop failures are reported immediately. These safeguards keep the conversation usable while server-side recovery repairs stale session state.",
      },
      {
        id: "visible-thread-rehydration",
        title: "Open tasks stay present during refreshes",
        description:
          "Visible task details are retained and re-requested across overlapping snapshot, subscription, and eviction work instead of briefly rendering as an empty conversation.",
        details:
          "Thread-detail retention now understands what is on screen, re-arms refreshes that race an in-flight snapshot, and normalizes projections more defensively. Cleanup also preserves archived tasks, newly forked or handed-off tasks, and soft-deleted history without proven manual-delete provenance.",
      },
    ],
  },
  {
    version: "0.6.2",
    date: "Jul 27",
    features: [
      {
        id: "universal-live-tool-activity",
        title: "Every agent's live tool work is visible",
        description:
          "Follow tools as they start, update, and finish across supported providers, with consistent labels and details directly in the transcript.",
        details:
          "Synara now normalizes live and settled tool activity into one presentation model, preserves expandable tool details and interactions, and reconciles terminal states without leaving duplicate or permanently running work rows behind.",
      },
      {
        id: "reliable-live-recovery",
        title: "Live tasks recover after reconnects",
        description:
          "Provider status, active turns, and thread details converge back to the server's real state after dropped connections or delayed events.",
        details:
          "Reconnect refreshes preserve useful status while new data arrives, stale live projections are fenced and repaired, settled turns stop polling, and thread-detail ownership is reconciled across lease, snapshot, and subscription races.",
      },
      {
        id: "follow-up-dispatch-mode",
        title: "Choose whether follow-ups queue or steer",
        description:
          "Set new messages sent during active work to wait their turn or steer the current agent immediately.",
        details:
          "The new conversation setting is searchable in Settings and is applied consistently by the composer while a task is running, with Queue as the predictable default and Steer available for more interactive workflows.",
      },
      {
        id: "recover-blocked-threads",
        title: "Blocked threads can be recovered",
        description:
          "When an uncertain provider delivery quarantines a thread, the error banner now offers a safe Unblock thread action.",
        details:
          "Synara abandons ambiguous blockers oldest-first, then replays only the skipped turn starts. This restores the conversation without risking a duplicate resend of the command whose delivery could not be proven.",
      },
      {
        id: "automation-and-desktop-resilience",
        title: "Automations and desktop recovery are tougher",
        description:
          "Dedicated automation runs, clearer completion policies, and bounded desktop crash recovery make unattended work more dependable.",
        details:
          "Automation self-cancellation is explicitly authorized, run state and completion policies persist more reliably, renderer crashes use bounded reload recovery with actionable prompts, and process supervision, executable lookup, terminal wrappers, worktrees, and Git status broadcasting handle failure boundaries more carefully.",
      },
      {
        id: "faster-startup-and-diffs",
        title: "Startup and large diffs do less work",
        description:
          "Synara loads expensive provider and diff machinery only when needed and computes working-tree statistics without transferring full patches.",
        details:
          "Shell environment probes and orchestration startup state are reused, route chunks are preloaded selectively, supervised process scans are throttled, and React Compiler coverage protects chat, picker, hook, and UI hot paths.",
      },
      {
        id: "storage-and-artifact-safety",
        title: "Local state stays safer",
        description:
          "Exclusive SQLite locking and stricter migration-artifact cleanup reduce the chance of competing writers or abandoned update files.",
        details:
          "Database access now proves exclusive ownership, migration backups and resumable artifacts receive broader retention and reclamation coverage, and orphan cleanup stays bounded to verified Synara-owned paths.",
      },
      {
        id: "custom-void-space",
        title: "Make the Void space your own",
        description:
          "Rename Void and choose its icon so unassigned projects fit the way you organize your workspace.",
        details:
          "The custom presentation is stored locally and appears consistently in the sidebar, Space switcher, project pickers, and creation flows, with validation and a one-step reset to the default.",
      },
      {
        id: "readability-and-interface-polish",
        title: "Small details are calmer and clearer",
        description:
          "Completion notifications retain useful Markdown context, command menus explain loading and empty states, and Settings are organized around user intent.",
        details:
          "This release also standardizes settings cards and elevated hover surfaces, simplifies subagent transcript rows, preserves the landing project color, keeps Ctrl-minus zoom working on Windows and browser guests, improves diff and composer hot paths, and makes fenced code, references, nested Markdown, and technical completion summaries safer and easier to read.",
      },
    ],
  },
  {
    version: "0.6.1",
    date: "Jul 25",
    features: [
      {
        id: "database-recovery",
        title: "Updates recover safely from interrupted migrations",
        description:
          "Synara now detects and repairs the database state that could leave some 0.6.0 installations stuck during startup.",
        details:
          "Migration lineage is validated before launch, recovery uses verified backups and resumable markers, and the desktop supervisor distinguishes recoverable migration failures from ordinary backend exits. The recovery path is covered on macOS, Linux, and Windows, including Windows-specific process and filesystem behavior.",
      },
      {
        id: "simpler-project-navigation",
        title: "Projects are easier to enter and switch",
        description:
          "Start from the project you want directly in the new-task heading, with fewer intermediate workspace screens and steadier navigation state.",
        details:
          "The project name in the empty-chat heading is now a picker trigger, Space navigation is normalized through one shared path, and Studio workspace metadata is repaired during migration so restored tasks open in the right place.",
      },
      {
        id: "reliable-diffs-and-git",
        title: "Diff and Git tools stay in sync",
        description:
          "Switch diff views, refresh repository state, and copy large virtualized changes without stale controls or missing content.",
        details:
          "The diff toolbar now derives its mode and selection consistently, Select All copies the complete virtualized diff, Git status refreshes after actions, and branch controls handle repository and worktree state more predictably.",
      },
      {
        id: "steadier-agent-sessions",
        title: "Agent sessions settle and recover more cleanly",
        description:
          "Claude, OpenCode, Pi, Codex, and other providers keep their model choices, runtime state, and shutdown boundaries aligned through reconnects and failures.",
        details:
          "This release fixes Pi model discovery against the current runtime SDK, ignores stale OpenCode plan agents, hardens Claude resume and permission handling, preserves WebSocket requests across reconnect boundaries, and proves process-tree teardown before replacing desktop or provider backends.",
      },
      {
        id: "clearer-live-status",
        title: "Live work is easier to read",
        description:
          "Automation rows show state-specific icons, task hydration is calmer, and active conversations avoid unnecessary projection and subscription churn.",
        details:
          "Automation status now distinguishes running, attention, failure, and settled states at a glance. Store projection, thread-detail retention, terminal cleanup, and sidebar updates were tightened so busy workspaces remain responsive and predictable.",
      },
    ],
  },
  {
    version: "0.6.0",
    date: "Jul 24",
    features: [
      {
        id: "external-synara-mcp",
        title: "Bring Synara to any MCP-capable agent",
        description:
          "Connect Codex, Claude Code, Claude Desktop, or another local MCP app, then let it discover your Synara workspace, launch isolated tasks, wait for results, and bring the answer back.",
        details:
          "Settings → Integrations now provides a copy-ready guided prompt for agentic clients, manual JSON configuration for Claude Desktop and other non-agentic clients, resumable pairing, all-or-selected project access, provider and model discovery, connection status, and immediate revocation. Connections expire, are rate-limited and capability-scoped, and default new work to managed worktrees with approval-required execution; local-checkout, full-access, and project-wide task reading stay behind explicit advanced permissions.",
      },
      {
        id: "built-in-synara-mcp",
        title: "Synara's agents can now operate Synara",
        description:
          "Every supported agent running inside Synara receives built-in tools to understand the app, delegate work, coordinate parallel tasks, inspect failures, and manage automations.",
        details:
          "The new Synara Agent Gateway can list and read projects and tasks, create one task or an exact multi-agent batch across providers and models, wait for every result, continue or interrupt work, rename or archive tasks, inspect runtime diagnostics, and manage automation lifecycles. Thread-bound authority, privilege caps, idempotent creation, isolated worktrees, and restart recovery keep delegated work visible and contained.",
      },
      {
        id: "project-spaces",
        title: "Organize projects into Spaces",
        description:
          "Create named, icon-based Spaces for the parts of your work that belong together, while unassigned projects remain easy to find in Void.",
        details:
          "Spaces support persisted ordering, project assignment, drag-and-drop movement, bulk moves, activity indicators, inline creation while adding a project, and numbered keyboard shortcuts for direct switching.",
      },
      {
        id: "automation-collaborators",
        title: "Automations become long-running collaborators",
        description:
          "Ask an agent to suggest or create scheduled and heartbeat automations with memory, limits, notifications, and clear review states.",
        details:
          "Automations now support standalone and heartbeat modes, persistent memory, cooldowns, maximum runs, notification and completion policies, pause and resume, proposal review, run reconciliation after interruptions, and richer list rows for unread results, failures, approvals, and changes that need attention.",
      },
      {
        id: "claude-subagents-workflows",
        title: "Claude subagents and workflows are first-class",
        description:
          "Follow Claude's native subagents and dynamic workflows as real Synara work, with live status, phases, tools, usage, steering, and background controls.",
        details:
          "Child tasks are navigable and independently visible, workflow cards show every phase and agent by default, model and effort stay live, and pause, resume, stop, foreground, and background actions remain synchronized through late events and provider restarts.",
      },
      {
        id: "cross-task-context",
        title: "Bring another task into the conversation",
        description:
          "Mention an existing Synara task from the composer to give the current agent the right recent context without copying a transcript by hand.",
        details:
          "Cross-task mentions include bounded recent conversation context together with the source project and provider identity, and disambiguate tasks that share the same title.",
      },
      {
        id: "faster-agent-work",
        title: "New work starts faster and streams lighter",
        description:
          "New chats paint sooner, model choices arrive earlier, and active turns spend less time on repeated setup, storage, and rendering work.",
        details:
          "Synara prefetches provider models before the composer opens, avoids a redundant first-turn Claude permission wait, prepares Codex overlays without blocking, parallelizes independent turn-start I/O, reduces streaming SQL work, and expands React Compiler coverage across the web app.",
      },
      {
        id: "provider-reliability",
        title: "Provider sessions stay truer to their capabilities",
        description:
          "Claude, Codex, Cursor, Droid, Grok, OpenCode, Kilo, Pi, and Antigravity receive a broad round of model, permission, resume, child-event, and completion fixes.",
        details:
          "Highlights include Fable 5 and Opus 4.8 in Pi, namespaced Cursor and Grok model support, accurate Claude context windows, official ACP SDK handling, app-owned OpenCode review commands, isolated Codex child events, safer provider updates, preserved blank PATH defaults, and an Antigravity hook that no longer launches Synara unexpectedly.",
      },
      {
        id: "desktop-runtime-hardening",
        title: "Desktop and browser lifecycles recover cleanly",
        description:
          "Browser control, Windows shutdown, managed worktrees, durable secrets, thread deletion, and macOS release finalization now fail and recover more predictably.",
        details:
          "The desktop browser bridge restores discovery, ownership, teardown, and reconnect behavior; Windows waits for the backend to stop; interrupted worktree cleanup resumes safely; deleted work cannot resurrect queued turns; credential writes survive interruption; and universal macOS releases preserve the correct update metadata.",
      },
      {
        id: "workspace-polish",
        title: "Hundreds of small edges feel calmer",
        description:
          "Sharper Markdown hierarchy, steadier pickers, better composer spacing, smarter sidebar priority, clearer Studio Git controls, and new shortcuts make daily work easier to scan.",
        details:
          "This release also adds Commit and Push from the active task, configurable AppSnap shortcuts, a folder opener in Studio, a slimmer running indicator, reliable Cmd+K search on macOS, fixed PR review counts, safer file-icon lookup, cleaner stacked composer panels, and a global new-task flow that uses the latest project state.",
      },
    ],
  },
  {
    version: "0.5.5",
    date: "Jul 17",
    features: [
      {
        id: "antigravity-provider",
        title: "Antigravity joins Synara",
        description:
          "Connect the Antigravity CLI as a first-class coding agent, with discovered models, reasoning controls, streaming activity, approvals, and resumable conversations.",
        details:
          "The new provider adapter covers installation and authentication guidance, model and effort discovery, session creation and resume, tool and plan events, permission requests, usage reporting, cancellation, and restart recovery. Synara also includes dedicated Antigravity branding throughout provider setup and selection.",
      },
      {
        id: "steadier-live-turns",
        title: "Live turns settle cleanly",
        description:
          "Working indicators and streamed turn chrome no longer linger after the underlying provider session has already finished.",
        details:
          "Turn settlement now follows the owning session lifecycle, while WebSocket RPC requests resolve or reject across close, timeout, send failure, and reconnect paths. This keeps pending UI state from becoming stuck during partial streams or interrupted connections.",
      },
      {
        id: "faster-chat-updates",
        title: "Active chats stay lighter",
        description:
          "Conversation updates do less repeated reconciliation work, keeping busy transcripts and sidebar-driven changes more responsive.",
        details:
          "Chat state now avoids redundant scans and projections during live updates, bundled theme seeds reset consistently, and common transcript behavior remains on the simpler rendering path without introducing new measurement loops.",
      },
      {
        id: "reliable-path-drops",
        title: "Dropped paths become reliable mentions",
        description:
          "Drop files and folders whose names contain spaces or parentheses into the composer without losing or mangling the path.",
        details:
          "Desktop path payloads are parsed and normalized through shared composer logic, then preserved as mentions across chat and Kanban task creation. Focused coverage includes encoded paths, multiple drops, punctuation, send normalization, and unsupported payloads.",
      },
      {
        id: "resilient-model-pickers",
        title: "Provider failures stay contained",
        description:
          "A failed Cursor model refresh no longer takes down the model picker or discards usable choices from other discovery sources.",
        details:
          "Model-catalog queries retain successful and cached data when one Cursor discovery path fails, while pull-request data is coalesced through shared list logic and picker popups use a unified interaction model. Diff headers now use Synara's own visual chrome for a more consistent workspace.",
      },
    ],
  },
  {
    version: "0.5.4",
    date: "Jul 15",
    features: [
      {
        id: "pull-request-workspace",
        title: "Review pull requests without leaving Synara",
        description:
          "Browse, search, and filter pull requests across your projects, then open a complete review workspace beside the conversation.",
        details:
          "The new GitHub CLI-backed Pull Requests view groups work by involvement and state, supports project-scoped discovery, and opens summary, code, and timeline views with checks, reviewers, commits, file changes, and discussion context.",
      },
      {
        id: "pull-request-actions",
        title: "Take action from the review workspace",
        description:
          "Comment, merge, close, reopen, and pin pull requests while keeping the latest repository state close at hand.",
        details:
          "Mutations use shared cache coordination, single-flight refreshes, guarded optimistic state, and recovery paths so overlapping actions and refreshes remain predictable. Pinned pull requests stay easy to return to from the project workspace.",
      },
      {
        id: "resilient-pr-discovery",
        title: "Repository failures stay contained",
        description:
          "One unavailable repository no longer prevents useful pull-request results from the rest of your workspace.",
        details:
          "GitHub CLI availability, authentication, repository discovery, partial-result errors, stale cached data, and retry recovery now have explicit states. Per-repository failures remain visible without discarding successful results.",
      },
      {
        id: "global-feedback",
        title: "Send feedback from anywhere",
        description:
          "Open the new feedback dialog from the command menu or with /feedback whenever an idea or problem comes up.",
        details:
          "Feedback is now a global workflow rather than a settings-only destination, with consistent command routing and a focused dialog that keeps the current task in place.",
      },
      {
        id: "desktop-window-restore",
        title: "Desktop windows reopen where you left them",
        description:
          "Synara restores the previous desktop window size, position, and maximized state while keeping reopened windows on a visible display.",
        details:
          "Window state is persisted across launches and validated against the current monitor layout, avoiding off-screen restoration when displays have changed.",
      },
      {
        id: "steadier-model-sessions",
        title: "Model and session behavior is more predictable",
        description:
          "Agent sessions, transcript rendering, model discovery, and reasoning controls now stay aligned across more providers.",
        details:
          "Session orchestration and transcript rendering share a cleaner lifecycle, Pi custom-provider authentication follows auth.json semantics, Cursor transport-only variants stay out of the picker, and Grok reasoning-effort options match provider capabilities. The interface also adopts the system UI font more consistently.",
      },
    ],
  },
  {
    version: "0.5.3",
    date: "Jul 14",
    features: [
      {
        id: "appsnap-capture",
        title: "Capture any Mac app straight into your task",
        description:
          "Press both Option keys to capture the window you are using and attach it to the current Synara task.",
        details:
          "AppSnap is an opt-in macOS workflow with a dedicated setup panel, permission guidance, capture feedback, app icons, and a first-run introduction. Captures stay tied to the active task without stealing focus, and the desktop helper is included in packaged Mac builds.",
      },
      {
        id: "durable-appsnap-drafts",
        title: "AppSnaps wait safely until you send",
        description:
          "Captured windows remain available through navigation, restarts, retries, and manual attachment flows.",
        details:
          "Pending image blobs are persisted outside the lightweight draft record, restored into the composer on startup, counted against attachment limits, deduplicated across retry paths, and hydrated immediately before send. Failed or overlapping captures recover without duplicating attachments or replaying feedback sounds.",
      },
      {
        id: "clearer-long-messages",
        title: "Long messages are easier to scan",
        description:
          "Large user messages collapse into a focused preview while rich markdown and attachment chips remain readable.",
        details:
          "Transcript measurement, overflow detection, markdown chip rendering, and the simple non-virtualized timeline path now work together more predictably, reducing layout churn without losing the full message on demand.",
      },
      {
        id: "steadier-agent-sessions",
        title: "Agent sessions fail more clearly",
        description:
          "ACP errors preserve more useful detail, and session and transcript state stay steadier during active work.",
        details:
          "ACP request failures now retain structured provider context, while session orchestration and transcript handling avoid redundant state transitions and keep live output presentation predictable.",
      },
    ],
  },
  {
    version: "0.5.2",
    date: "Jul 13",
    features: [
      {
        id: "droid-provider",
        title: "Factory Droid is now a first-class provider",
        description:
          "Droid is now available alongside Synara's other agents, with runtime model discovery, session import, token multipliers, and resilient resume and recovery.",
        details:
          "Synara now connects to Factory Droid through ACP, discovers models and their switching capabilities at runtime, imports existing Droid sessions, carries context across forks and restarts, and keeps bootstrap, configuration, and turn teardown state coherent. The release also adds the Factory logo and richer Droid token reporting.",
      },
      {
        id: "large-history-startup",
        title: "Large conversation histories start reliably",
        description:
          "Synara now upgrades large local histories without leaving the project list stuck on its loading screen.",
        details:
          "The activity-sequence backfill now builds one indexed lookup instead of repeatedly scanning the entire event history. A database with more than 180,000 activities completes the recovery in seconds while preserving every project, thread, message, and activity.",
      },
      {
        id: "keyboard-model-cycling",
        title: "Switch models from the keyboard",
        description:
          "Use Alt+] and Alt+[ to cycle through available models without leaving the conversation.",
        details:
          "The shortcuts use the active provider's available model options and keep model selection quick during an ongoing workflow.",
      },
      {
        id: "unfinished-task-lists",
        title: "Unfinished task lists stay visible",
        description:
          "Task lists now remain in the transcript after a turn completes, making follow-up work easier to resume.",
        details:
          "Runtime task projections preserve unfinished items after completion while keeping finished and resumed task state consistent.",
      },
      {
        id: "file-undo-chat-history",
        title: "File undo leaves chat history intact",
        description:
          "Undoing an agent turn now rolls back its files without deleting the conversation that explains the change.",
        details:
          "Turn-scoped checkpoints restore workspace state while preserving transcript history and provider conversation state.",
      },
      {
        id: "cross-platform-agent-polish",
        title: "Smoother cross-platform agent workflows",
        description:
          "Codex model options, Windows launching, project folder labels, and Git status checks now behave more predictably across platforms.",
        details:
          "Runtime-discovered Codex reasoning efforts map correctly, the Windows CLI path forwards arguments reliably, project picker labels match the host OS, and Git status handles directories outside repositories gracefully.",
      },
      {
        id: "calmer-file-change-header",
        title: "File changes are calmer to scan",
        description:
          "File-change headers use a softer visual treatment, keeping active work readable without competing with the diff itself.",
      },
    ],
  },
  {
    version: "0.5.0",
    date: "Jul 11",
    features: [
      {
        id: "synara-identity",
        title: "Synara, all the way through",
        description:
          "The app now uses one identity everywhere, from its desktop installation and command line to packages, settings, diagnostics, and release artifacts.",
        details:
          "The desktop bundle is now com.emanueledipietro.synara, the CLI is @synara/cli with the synara command, and every first-party runtime identifier uses the Synara namespace. The 0.4.2 bridge preserves renderer state during the origin change.",
      },
      {
        id: "claude-context-and-resume",
        title: "Claude keeps context under control",
        description:
          "Claude sessions now report live context usage, warn before compaction, switch model and context settings in place, and resume with their safeguards intact.",
        details:
          "The adapter combines SDK context controls with accumulated token usage, preserves the effective context window across responses, keeps fallback reroutes pinned until you choose another model, and stores resume state without forcing unnecessary provider restarts.",
      },
      {
        id: "provider-task-progress",
        title: "Agent task progress stays visible",
        description:
          "Claude task tools and Codex task events now appear through one shared progress stream, so resumable work is easier to follow while it runs.",
        details:
          "Claude TaskCreate, TaskUpdate, TaskGet, TaskList, and TodoWrite results are normalized into the shared runtime task list and persisted in the resume cursor. Codex task events and provider summaries use the same projection, with coverage for reconnects and resumed sessions.",
      },
      {
        id: "codex-stream-reliability",
        title: "Codex reasoning and streams are easier to trust",
        description:
          "Codex reasoning summaries, context compaction, task updates, and noisy app-server output are handled more reliably, keeping live transcripts clearer during long turns.",
        details:
          "The app-server bridge now ignores non-protocol stdout safely, preserves provider-authored reasoning summaries, normalizes runtime events, and hardens resume and ingestion paths so progress is not lost between streamed updates.",
      },
      {
        id: "faster-recovery",
        title: "Chat startup and recovery are lighter",
        description:
          "Chat dock panels load on demand, deleted projects remain safe client tombstones, and browser profile migrations repair database sidecars transactionally instead of leaving partial state behind.",
        details:
          "The chat route measures LCP while deferring secondary panels, while project deletion and desktop profile repair now preserve predictable local state through reloads, retries, and interrupted migrations.",
      },
      {
        id: "safer-release-updates",
        title: "Desktop updates have stronger guardrails",
        description:
          "Release automation now validates compatibility-feed manifests and protects the packaged desktop from unsafe bundle swaps across update and startup paths.",
        details:
          "The release workflow verifies the pinned updater lane, keeps clean releases off the compatibility channel, repairs update-feed metadata, and hardens desktop startup when an app.asar swap is detected.",
      },
    ],
  },
  {
    version: "0.4.2",
    date: "Jul 9",
    features: [
      {
        id: "synara-identity-bridge",
        title: "Synara is preparing a seamless identity upgrade",
        description:
          "Launch this version at least once before installing the next Synara release so your drafts, pins, theme, browser state, and other local interface preferences move with you.",
        details:
          "This bridge writes a validated Synara-only snapshot of renderer state, keeps existing project and thread data intact, and prepares database and checkpoint metadata for the final identity cutover. Earlier command and environment aliases are accepted by this bridge release only and will be removed next.",
      },
      {
        id: "claude-usage-reliability",
        title: "Claude threads use far fewer tokens and restart less",
        description:
          "Long Claude conversations now track their 1M-token context window per thread, compact automatically, and switch models without restarting the session — ending runaway usage.",
        details:
          "Each thread tracks its own context window and warns as usage approaches the limit. After a safeguard reroute, the fallback model stays pinned until you explicitly pick another model, and model or context-window changes apply in-session instead of tearing the session down.",
      },
      {
        id: "desktop-update-verification",
        title: "Desktop updates now verify their own installs",
        description:
          "Synara checks that an update actually installed after restart, detects failed installs, and recovers instead of silently staying on the old version.",
        details:
          "A durable install marker survives restarts and tracks handoff state, an install watchdog recovers from hung installs, and on macOS dedicated diagnostics capture updater state to make failures actionable.",
      },
      {
        id: "studio-and-migration-fixes",
        title: "Studio shortcut and migration fixes",
        description:
          "The new-chat keyboard shortcut now routes correctly inside Studio, composer drafts survive the storage migration, and incomplete legacy home imports repair themselves.",
        details:
          "Renderer storage migration is guaranteed to run before app hydration, the legacy environment identity is restored from the bridge marker, and checkpoint metadata is canonicalized while keeping existing persisted refs readable.",
      },
    ],
  },
  {
    version: "0.4.1",
    date: "Jul 9",
    features: [
      {
        id: "studio-workspace",
        title: "A dedicated Studio workspace for agent-led work",
        description:
          "Studio gives long-running, agent-led work its own focused space, keeping it distinct from your regular chats while making it quick to start or revisit.",
        details:
          "Studio projects, threads, routing, sidebar rows, empty-state entry points, and restore behavior now share a clear workspace boundary. The release also hardens cross-kind project ownership so a regular chat and a Studio thread cannot accidentally reuse the same container.",
      },
      {
        id: "studio-outputs",
        title: "Studio outputs are collected where you need them",
        description:
          "Files, generated images, and other agent outputs from Studio are surfaced in the Environment panel so finished work is easier to find and open.",
        details:
          "The server records Studio output activity and generated-image metadata, then projects it into a dedicated Environment section with resilient display helpers and targeted coverage for output ordering and presentation.",
      },
      {
        id: "worktree-setup",
        title: "Starting work in a worktree is more transparent",
        description:
          "Project actions now make worktree setup visible, so you can understand what is being prepared before a new workspace-backed thread starts.",
        details:
          "New setup steps and timeline states expose progress and failure more clearly, while the underlying scaffold path self-heals and keeps project/worktree ownership consistent through retries and restores.",
      },
      {
        id: "restore-and-routing-reliability",
        title: "Returning to a chat or Studio is more reliable",
        description:
          "Synara is more careful about restoring the right destination after reloads, segment switches, reconnects, and partially completed project creation.",
        details:
          "Routing now prefers canonical containers, waits for snapshot hydration where needed, fails closed on ambiguous thread kinds, and guards against overlapping fresh-chat creation so drafts and active work land in the intended surface.",
      },
      {
        id: "steadier-live-transcripts",
        title: "Live transcripts stay steadier during active work",
        description:
          "Transcript rendering and active-turn behavior have been refined to keep ongoing agent work easier to follow without needless scroll or layout churn.",
        details:
          "The session orchestration and timeline paths were refactored with focused coverage for worktree setup, transcript rows, sidebar visibility, and workspace handoffs, preserving predictable behavior as sessions stream and reconnect.",
      },
      {
        id: "provider-and-windows-hardening",
        title: "Safer provider startup and Windows launching",
        description:
          "Authentication preparation and provider launch handling are more robust, including a fix for launching Codex on Windows.",
        details:
          "The release prepares the Codex auth overlay before dependent startup paths run, hardens process environment handling, and includes the Windows launcher repair alongside broader orchestration and projection reliability work.",
      },
    ],
  },
  {
    version: "0.4.0",
    date: "Jul 6",
    features: [
      {
        id: "prompt-history-attachments",
        title: "Prompt history keeps drafts and attachments together",
        description:
          "Browsing your previous prompts no longer strips the attachments from the draft you are building, so history navigation is safer for image- and file-heavy follow-ups.",
        details:
          "Composer draft history now preserves attachment state while you move through previous prompts, resets stale navigation state more carefully, and avoids duplicate optimistic history entries after sends.",
      },
      {
        id: "pr-environment-panel",
        title: "Pull request context is clearer in the Environment panel",
        description:
          "Threads attached to GitHub pull requests now surface richer PR context, including merged-state handling and more readable review/check previews.",
        details:
          "The PR snapshot path now captures pull request data for the Environment panel, handles merged PRs more predictably, trims long review previews, dedupes GitHub field requests, and tightens merge-head formatting.",
      },
      {
        id: "claude-rate-limits",
        title: "Claude rate limits fail more gracefully",
        description:
          "When Claude reports usage or rate-limit trouble, Synara now presents the condition more calmly instead of turning it into a generic provider failure.",
        details:
          "Provider usage handling now narrows usage summary types more safely and treats Claude usage limit responses as a recoverable, user-facing state with focused parser and resilience coverage.",
      },
      {
        id: "desktop-stderr-resilience",
        title: "Desktop restarts handle broken stderr pipes",
        description:
          "The desktop app is less likely to crash or get noisy when a restarted child process loses its stderr pipe during shutdown or relaunch.",
        details:
          "Desktop process restart handling now tolerates broken stderr writes, including the EPIPE path that could appear while the app was restarting provider or server processes.",
      },
      {
        id: "release-polish",
        title: "Small reliability fixes across agents and PR flows",
        description:
          "This release rounds off recent agent-session and pull-request work with tighter assertions, safer formatting, and cleaner edge-case behavior.",
        details:
          "The release includes automation migration lineage assertion fixes, PR snapshot review follow-up fixes, provider usage type narrowing, and general cleanup from the prompt-history and PR environment-panel review loops.",
      },
    ],
  },
  {
    version: "0.3.9",
    date: "Jul 5",
    features: [
      {
        id: "thread-export-zip",
        title: "Export a thread as a ZIP",
        description:
          "Type `/export` in a saved, idle chat to download a portable archive with the full thread projection and a readable Markdown transcript.",
        details:
          "The export route streams `thread.json` and `transcript.md` through the server with shared eligibility checks, desktop-friendly CORS/error handling, large-thread history hydration, and browser download support from both typed slash commands and the command menu.",
      },
      {
        id: "archived-profile-stats",
        title: "Archived stats survive cleanup",
        description:
          "Deleting or purging old threads no longer erases their lifetime contribution to profile stats, so cleanup keeps your usage history intact.",
        details:
          "Thread deletion now snapshots profile aggregates before purging rows, merges archived stats back into profile queries, preserves command receipts, cleans checkpoint refs carefully, and includes a migration plus purge/retention regression coverage.",
      },
      {
        id: "active-turn-working-header",
        title: "Active turns show steady work timing",
        description:
          "While an agent is working, the transcript now keeps a stable 'Working for' header at the top of the active turn instead of relying only on a transient shimmer row.",
        details:
          "MessagesTimeline now inserts a stable active-turn header for duration display while preserving the existing setup shimmer, making live turns easier to scan and less jumpy during layout updates.",
      },
      {
        id: "terminal-shutdown-escalation",
        title: "Terminal shutdown is more reliable",
        description:
          "Synara is better at shutting down stubborn terminal process trees without returning early while child processes are still alive.",
        details:
          "TerminalManager now routes shutdown through a dedicated process-tree killer with SIGTERM-to-SIGKILL escalation, cancellation when processes exit cleanly, nested process activity coverage, and tests for disposal timing.",
      },
      {
        id: "acp-resume-message-ids",
        title: "Resumed ACP replies stay distinct",
        description:
          "ACP-backed sessions are less likely to lose assistant replies after a restart or resume because fallback assistant message IDs no longer collide across runtime instances.",
        details:
          "A per-runtime instance ID is included in fallback ACP assistant item IDs, preventing resumed sessions with the same provider session ID and segment index from overwriting earlier transcript messages.",
      },
      {
        id: "git-writing-model-picker",
        title: "Git writing respects OpenCode and Kilo models",
        description:
          "Git commit, diff summary, and PR text generation now honor runtime-discovered OpenCode and Kilo model selections from Settings.",
        details:
          "Settings now persists discovered Git-writing model options, git actions pass the chosen provider/model through the shared contracts, and query cache keys include the text-generation selection so generated commit/PR text routes to the intended backend.",
      },
    ],
  },
  {
    version: "0.3.8",
    date: "Jul 3",
    features: [
      {
        id: "grok-resume-replay-resilience",
        title: "Grok resume handles long sessions more safely",
        description:
          "Grok and other ACP-backed sessions are better at resuming after compaction or reconnects without replaying messages into the wrong runtime or growing memory unexpectedly.",
        details:
          "ACP resume now drops replay before the event consumer is attached, seeds compaction quiet windows from response timing, hardens provider/runtime ingestion, and covers JSON-RPC/session-runtime edge cases that previously made resume replay fragile.",
      },
      {
        id: "worktree-setup-status",
        title: "Worktree setup failures recover cleanly",
        description:
          "When a worktree setup step fails, Synara now shows the failed setup state, keeps the timeline from looking stuck, and resets the local dispatch when you send again.",
        details:
          "ChatView and timeline setup snapshots now carry explicit setup step status, targeted cleanup for failed local dispatches, and focused browser/unit coverage for new-turn reset and setup rows.",
      },
      {
        id: "automation-sent-label",
        title: "Automation messages are labeled",
        description:
          "Prompts sent by an automation now carry a lightweight 'Sent via Automation' label above the bubble, so you can tell at a glance which turns you typed and which a scheduled or heartbeat run kicked off.",
        details:
          "User turns dispatched by the automation engine now persist a `dispatchOrigin` on the message end to end (command → event → projection → snapshot), and the transcript renders a clock-marked chip that mirrors the existing steering label.",
      },
      {
        id: "approval-choice-polish",
        title: "Approval prompts are easier to answer",
        description:
          "Pending approvals now use a clearer shared choice-row layout, with steadier panel behavior and browser coverage for allow/deny decisions.",
        details:
          "ComposerPendingApprovalPanel now shares ComposerChoiceRow structure with pending inputs, tracks decision actions in browser tests, and trims duplicated action styling.",
      },
      {
        id: "startup-keepalive-gating",
        title: "Startup does less surprise work",
        description:
          "Synara avoids unnecessary provider refresh work during startup and gates Claude keepalive behavior more carefully, so opening the app is calmer and less likely to fight credential checks.",
        details:
          "Server startup no longer runs provider refresh eagerly, Claude keepalive respects auth-state timing, provider usage hooks handle inactive summaries more predictably, and related settings/server query invalidation paths have tests.",
      },
      {
        id: "collapsed-work-timing",
        title: "Folded work rows report time more accurately",
        description:
          "Collapsed transcript segments now show a 'Worked for' duration that spans the whole folded section, not just a single row inside it.",
        details:
          "Timeline duration grouping now tracks folded row boundaries and tests the aggregate timing behavior so compact transcripts better match what actually happened.",
      },
    ],
  },
  {
    version: "0.3.7",
    date: "Jul 2",
    features: [
      {
        id: "update-download-progress",
        title: "Update downloads show their progress",
        description:
          "When Synara is downloading a desktop update, the sidebar update button now shows a live percent badge so you can tell whether it is moving or nearly ready.",
        details:
          "The desktop update helper now clamps reported download percentages, hides them outside active downloads, and covers edge cases for null, negative, oversized, and fractional progress values.",
      },
      {
        id: "claude-auth-status-stability",
        title: "Claude auth checks are less jumpy",
        description:
          "Claude sessions are less likely to be marked logged out during refresh-token races, especially when health checks and the macOS credential keepalive run near the same time.",
        details:
          "`claude auth status` is now serialized through a shared lock, retried once for structured false negatives, and can fall back to verified local credential metadata before showing an unauthenticated state.",
      },
      {
        id: "checkpoint-baseline-resilience",
        title: "Turn checkpoints are harder to confuse",
        description:
          "Synara preserves the first pre-turn snapshot more carefully, so transcript diffs and restore points better match what was on disk when you pressed send.",
        details:
          "Checkpoint capture now has single-flight behavior per repo/ref, a bounded capture timeout, first-writer-wins `skipIfExists` baselines, and extra recovery when a startup or backup path missed the original message baseline.",
      },
      {
        id: "chat-sidebar-polish",
        title: "The sidebar chat list behaves more naturally",
        description:
          "The Chats section now lives with the rest of the scrollable sidebar content, has a familiar disclosure chevron, and keeps the footer focused on account/update controls.",
        details:
          "Sidebar chat collapse state now exposes `aria-expanded`, reuses the shared disclosure chevron, and separates chat rows from the footer while preserving sort and new-chat actions.",
      },
      {
        id: "first-send-environment-panel",
        title: "First sends keep the workspace calm",
        description:
          "Starting from an empty chat no longer opens the Environment panel by surprise after the first message turns the landing view into a transcript.",
        details:
          "ChatView now records a closed environment-panel preference when sending from the centered empty landing, preventing the default-open policy from popping the panel into a just-started conversation.",
      },
      {
        id: "provider-health-parser-coverage",
        title: "Provider health parsing is easier to trust",
        description:
          "Provider CLI output handling and Claude auth interpretation now have clearer, isolated parsing paths with more focused tests around failure and metadata cases.",
        details:
          "Generic CLI-output helpers moved out of ProviderHealth, Claude auth parsing moved into a pure module, and new tests cover auth JSON markers, credential summaries, the auth-status lock, checkpoint single-flight behavior, and provider health edge cases.",
      },
    ],
  },
  {
    version: "0.3.6",
    date: "Jun 30",
    features: [
      {
        id: "cursor-launch-fallbacks",
        title: "Cursor launch fallback is much sturdier",
        description:
          "Synara now finds Cursor agent commands across more install layouts, including bundled sibling shims and legacy shim locations, while rejecting unsafe fallbacks.",
        details:
          "Cursor ACP command discovery now resolves safer CLI paths, honors bundled sibling launchers, preserves legacy shim coverage, and avoids falling back to paths that do not match the expected Cursor agent shape.",
      },
      {
        id: "muxy-open-in",
        title: "Muxy can open from Synara",
        description:
          "Open-in support now recognizes Muxy, so editor/open buttons can hand files to the right desktop target when Muxy is part of your workflow.",
        details:
          "Editor metadata, open-route handling, and focused coverage were extended so Muxy is treated as a supported external app alongside the existing editor launch targets.",
      },
      {
        id: "live-message-trail",
        title: "Live chats leave a clearer message trail",
        description:
          "Active replies now expose a calmer live trail through the transcript, making long-running turns easier to follow while new work arrives.",
        details:
          "The transcript gained MessageTrail rendering, shared message-trail logic, browser coverage, and timeline integration so live assistant activity can stay visible without fighting the normal message rows.",
      },
      {
        id: "clipboard-image-sharing",
        title: "Image sharing works better on desktop",
        description:
          "Share cards and exported profile visuals can now use the desktop clipboard image path, making it easier to paste polished snapshots elsewhere.",
        details:
          "The web share-card export path now cooperates with desktop clipboard IPC, including preload contracts and browser-side helpers for copying generated image blobs.",
      },
      {
        id: "claude-credential-keepalive",
        title: "Claude credentials stay fresh longer",
        description:
          "Synara refreshes Claude credential freshness on macOS so long sessions are less likely to hit the familiar stale-token sign-in failure.",
        details:
          "A Claude credential keepalive helper, adapter integration, and focused tests now keep the OAuth token file active enough to avoid the roughly eight-hour stale credential path.",
      },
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
  {
    version: "0.3.5",
    date: "Jun 30",
    features: [
      {
        id: "temporary-thread-promotion",
        title: "Temporary chats graduate more naturally",
        description:
          "Draft and temporary threads now promote into the main chat flow more predictably, with clearer naming and steadier routing once work becomes real.",
        details:
          "Disposable-thread helpers were renamed around temporary-thread behavior, ChatView and sidebar state now share the promotion path, and timeline coverage guards the new handoff from temporary work into durable chat rows.",
      },
      {
        id: "archive-undo-toast",
        title: "Archived chats are easier to recover",
        description:
          "Archive actions now use an undo toast instead of an interrupting confirmation dialog, so cleaning up threads is faster while still giving you a quick escape hatch.",
        details:
          "The sidebar archive flow, shared toast primitive, settings surfaces, environment panel hints, and threadArchive helper now cooperate around immediate archive plus undo behavior.",
      },
      {
        id: "pending-input-and-work-polish",
        title: "Pending inputs and work rows feel calmer",
        description:
          "User-input prompts, queued composer state, work rows, tool details, markdown spacing, and composer preview surfaces were tightened so active sessions scan better.",
        details:
          "Composer pending-input panels now float more cleanly in the stack, queued headers and work rows have focused coverage, and shared rendering helpers reduce small inconsistencies across tool and diff displays.",
      },
      {
        id: "macos-icon-cache-refresh",
        title: "macOS icon refreshes after app updates",
        description:
          "The desktop app now refreshes macOS icon caches on startup/update paths so Dock and Finder icons are less likely to stay stale after an icon change.",
        details:
          "A dedicated macOS icon-cache refresh helper was added to the desktop main process with coverage for the app-support marker, cache invalidation command, and platform gating.",
      },
      {
        id: "settings-and-export-cleanup",
        title: "Settings, heatmaps, and labels got a tidy pass",
        description:
          "The settings route, activity heatmap export, share cards, model/traits pickers, sidebar labels, and dark-mode composer border all received small polish fixes.",
        details:
          "This release cleans up settings panel primitives, aligns heatmap and diff-rendering helpers, restores a dark-mode composer input border, simplifies repeated labels, and trims a handful of dense UI edges.",
      },
    ],
  },
  {
    version: "0.3.4",
    date: "Jun 29",
    features: [
      {
        id: "assistant-streaming-default",
        title: "Assistant streaming is on by default",
        description:
          "New installs now start with assistant streaming enabled, so replies feel live immediately without needing a settings pass first.",
        details:
          "The default app settings and shared settings schema now agree on streamed assistant output, keeping fresh web and server state aligned.",
      },
      {
        id: "smooth-transcript-follow",
        title: "Live transcript follow feels smoother",
        description:
          "Streaming replies, optimistic sends, tool details, and message entry animations now keep the transcript pinned more predictably while work is active.",
        details:
          "ChatView, ChatTranscriptPane, MessagesTimeline, smooth streamed text, and browser regression coverage were tightened so live assistant text and tool rows do not fight the scroll position.",
      },
      {
        id: "provider-health-hardening",
        title: "Provider health handles more real-world CLI states",
        description:
          "Claude, Cursor, and OpenCode status checks are sturdier around credentials, headless environments, model probes, and transient command failures.",
        details:
          "Provider health now detects usable local Claude CLI credentials before passing process env through, runs Cursor ACP probes with a safer headless env, handles model-probe failures without marking an authenticated provider unusable, and expands focused provider-health coverage.",
      },
      {
        id: "opencode-retry-warnings",
        title: "OpenCode retry warnings are easier to follow",
        description:
          "Retry warnings from OpenCode now stay in the work-log flow and collapse consistently across turns instead of cluttering the main conversation.",
        details:
          "Provider runtime ingestion and session logic now preserve OpenCode retry-warning metadata, keep it attached to work rows, and cover repeated warning behavior in both server and web tests.",
      },
      {
        id: "tool-and-agent-polish",
        title: "Tool rows and agent markers are cleaner",
        description:
          "Agent mentions, task rows, tool labels, file-change rows, chat seams, and switches received a small polish pass that makes dense chats easier to scan.",
        details:
          "Synara now reuses the central robot glyph for agent chips, improves file-change and tool-call labels, refines chat card contrast, and tightens shared switch sizing, thumb travel, and animation.",
      },
      {
        id: "release-gate-type-fixes",
        title: "Release gates tightened browser and provider tests",
        description:
          "The v0.3.4 deep release pass fixed exact-optional type drift in transcript browser coverage and provider health checks before publishing.",
        details:
          "The release pass corrected a browser `scrollTo` test helper so it no longer passes explicit `undefined` optional fields, fixed a Claude health env call the same way, and updated a ProviderHealth test to use the Effect platform error tag supported by this workspace.",
      },
    ],
  },
  {
    version: "0.3.3",
    date: "Jun 28",
    features: [
      {
        id: "windows-vscode-store-launch",
        title: "VS Code from the Microsoft Store opens correctly on Windows",
        description:
          "Synara can now launch VS Code Store installs through the right Windows app identity and URI fallback, so editor buttons work even when the normal `code` command is unavailable.",
        details:
          "Editor launch discovery now understands Windows packaged app metadata, adds VS Code and VS Code Insiders Store coverage, falls back from command launch to URI activation, and keeps file-manager launches isolated from editor-specific behavior.",
      },
      {
        id: "provider-update-checks",
        title: "Provider update checks are now optional",
        description:
          "A new settings toggle lets you disable provider update checks when you want Synara to stay quieter about external CLI versions.",
        details:
          "Provider health, server settings, app settings migration, settings search, root notifications, and provider update filtering now share the same `enableProviderUpdateChecks` flag so background update notices respect the user's preference.",
      },
      {
        id: "icons-and-logo-refresh",
        title: "The app icon and Synara mark look cleaner",
        description:
          "The desktop, web, marketing, and release assets were refreshed so the Synara icon renders more consistently across macOS, Windows, browser favicons, and update artifacts.",
        details:
          "This release refreshes the inline Synara logo path, replaces generated icon assets from the full source image, corrects macOS bundle icon handling after the rounded-icon Ventura pass, and removes a literal Dock-icon workaround that was not the final direction.",
      },
      {
        id: "workspace-explorer-polish",
        title: "Workspace browsing feels more unified",
        description:
          "Workspace explorer navigation, file-row presentation, diff stat labels, and shortcut settings now use more shared behavior, making file browsing and review surfaces easier to scan.",
        details:
          "Explorer keyboard navigation moved into shared logic with coverage, DockExplorerPane and workspaceExplorer were simplified, keyboard shortcut settings gained a clearer panel, and file/diff row styling now lines up with the rest of the workspace UI.",
      },
      {
        id: "lighter-idle-polling",
        title: "Idle server polling is lighter",
        description:
          "Synara polls local server state less aggressively while idle, reducing background work without changing the active-session refresh path.",
        details:
          "The server React Query helper now separates active and idle refresh intervals, the sidebar uses the calmer idle cadence, and focused tests cover the interval behavior.",
      },
      {
        id: "release-gate-cleanups",
        title: "Release gates caught a few small compatibility fixes",
        description:
          "The v0.3.3 release pass tightened formatting, settings test coverage, and Effect API compatibility before publishing.",
        details:
          "The release check formatted recent Windows editor-launch and desktop artifact code, updated the web settings push fixture for provider update checks, and switched one editor fallback path from `Effect.catchAll` to the Effect API used by this workspace.",
      },
    ],
  },
  {
    version: "0.3.2",
    date: "Jun 27",
    features: [
      {
        id: "branch-toolbar-projects",
        title: "Project switching moved closer to your branch work",
        description:
          "The branch toolbar can now show and change the active project, so project, branch, and worktree context are easier to keep aligned while you move around Synara.",
        details:
          "This release teaches the branch toolbar about project selection, shared home-chat containers, draft-thread mapping, project creation recovery, and project picker state so navigation does not depend only on the sidebar.",
      },
      {
        id: "absolute-file-previews",
        title: "Local previews can open more real files",
        description:
          "Absolute local file paths now get preview grants, making image, PDF, and workspace previews more reliable when agent output points at files on disk.",
        details:
          "The server now grants and validates local preview access more carefully, including trusted-origin checks, local image route coverage, workspace file-system normalization, and web-side preview/download handling for absolute paths.",
      },
      {
        id: "review-file-tree",
        title: "Review diffs have a collapsible file tree",
        description:
          "The diff panel now has a review file tree, giving larger review batches a clearer outline before you dive into individual patches.",
        details:
          "Synara now builds file diff trees, renders a collapsible review panel with shared disclosure motion, and reuses file-row styling so review navigation feels closer to the rest of the workspace.",
      },
      {
        id: "workspace-explorer",
        title: "The workspace explorer is tidier",
        description:
          "The right-side workspace explorer and preview header were split into cleaner pieces, reducing composer chrome churn and making file browsing steadier.",
        details:
          "Workspace browsing now lives behind a reusable dock explorer pane and workspace explorer helpers, with tighter right-dock activation metadata, preview header behavior, and composer measurement boundaries.",
      },
      {
        id: "send-readiness",
        title: "Send actions check provider readiness first",
        description:
          "Starting a chat, Kanban task, or handoff now refreshes provider availability before sending and returns focus to the composer more consistently.",
        details:
          "Provider availability refresh has dedicated helpers and coverage, while ChatView, Kanban submit flows, thread handoff, and route startup paths now share more predictable send-readiness behavior.",
      },
      {
        id: "visual-polish",
        title: "Explorer icons and working states feel more coherent",
        description:
          "File explorer icons, working shimmers, route inset surfaces, composer pickers, and sidebar details received a focused visual cleanup pass.",
        details:
          "This release unifies more icon choices through central icon helpers, refines shimmer styling, tightens compact route surfaces, and keeps repeated explorer/sidebar affordances closer to the same visual language.",
      },
      {
        id: "transcript-session-state",
        title: "Long sessions keep their footing better",
        description:
          "Transcript scrolling, session state, sidebar routing, and draft equality checks were refactored so active work stays calmer across thread and project changes.",
        details:
          "ChatView now separates more browser-specific behavior, route inset layout has focused coverage, draft-thread comparisons are stricter, and project/chat container helpers handle exact optional state more safely.",
      },
    ],
  },
  {
    version: "0.3.1",
    date: "Jun 26",
    features: [
      {
        id: "tool-call-details",
        title: "Tool calls are easier to inspect",
        description:
          "Transcript tool calls now expose clearer detail dialogs for shell commands, patches, file changes, and tool output, so review-heavy chats are easier to audit.",
        details:
          "Synara now formats tool command transcripts, normalizes patch/change output, labels more tool kinds consistently, preserves structured work metadata through the timeline, and adds focused coverage for tool-call labels and formatting.",
      },
      {
        id: "transcript-flow",
        title: "Long chats stay calmer while work is running",
        description:
          "Transcript grouping and scroll behavior were refined so live assistant text, collapsed work rows, sidechat panes, and tool-only activity behave more predictably.",
        details:
          "This release tightens message timeline derivation, keeps real assistant text separate from tool/work rows, improves collapsed-turn signatures, preserves assistant selection actions, and adds focused tests for timeline rows and ChatView state.",
      },
      {
        id: "multi-pane-navigation",
        title: "Multi-pane work is quicker to navigate",
        description:
          "Recent views, split chats, pinned threads, hover cards, and project sidebar actions received a round of smaller navigation polish.",
        details:
          "Recent view switching, sidebar hover-card anchors, thread/project hover content, pin toggles, chat header actions, project shortcut targets, and split/sidechat affordances now share more predictable state and keyboard routing.",
      },
      {
        id: "keybindings",
        title: "Keyboard shortcuts got stricter",
        description:
          "Shortcut defaults and migrations are now safer, with better handling for chat creation, terminal actions, navigation, and stale keybinding rows.",
        details:
          "Server and web keybinding logic now validates persisted bindings more carefully, avoids carrying conflicting defaults forward, improves new-chat/new-terminal command resolution, and has expanded regression coverage.",
      },
      {
        id: "provider-runtime-reliability",
        title: "Providers recover from more edge cases",
        description:
          "Codex, Gemini, Grok, Cursor, OpenCode, and provider health paths are sturdier around runtime events, discovery, process cleanup, and idle sessions.",
        details:
          "Provider runtime ingestion now handles more canonical event shapes, Gemini ACP probing is more defensive, provider service behavior has broader coverage, idle runtime cleanup was tightened, process runner handling is safer, and Codex review/compaction progress is easier to reconcile.",
      },
      {
        id: "automation-approval-safety",
        title: "Automation setup asks for the right approval",
        description:
          "Automation creation and updates now separate setup prompts, update-only flows, approval fallbacks, and risk acknowledgement more carefully.",
        details:
          "This release hardens conversational automation setup, preserves update-only approval paths, restores the approval fallback, strips carried setup filler from prompts, and keeps the risk acknowledgement gate attached to dispatch.",
      },
      {
        id: "desktop-update-hardening",
        title: "Desktop updates and startup are quieter",
        description:
          "The desktop shell now suppresses noisy Node warnings in more places and hardens electron-updater command handling on Windows.",
        details:
          "Desktop startup applies safer warning handling, voice transcription edge cases were tightened, and electron updater command construction now has dedicated security coverage around Windows process spawning.",
      },
      {
        id: "icons-and-ui-polish",
        title: "The interface has more useful visual signals",
        description:
          "Provider icons, central icon assets, model pickers, composer controls, automation banners, Kanban cards, preview cards, and tooltips were cleaned up in small but visible ways.",
        details:
          "Synara now ships a curated central-icons set, improves provider/model picker presentation, refines composer picker and automation banners, adds better project/thread hover details, and keeps repeated UI surfaces closer to the same visual language.",
      },
    ],
  },
  {
    version: "0.3.0",
    date: "Jun 24",
    features: [
      {
        id: "automations-workspace",
        title: "Automations are a real workspace surface",
        description:
          "Synara now has first-class Automations for scheduled agent work, with sidebar navigation, list/detail pages, run history, triage actions, and inline editing.",
        details:
          "This release wires automation contracts, persistence, scheduler leases, run tracking, RPC methods, sidebar badges, Current/Paused views, detail routes, editable fields, previous-run history, and result triage so scheduled work lives inside the same thread/provider/worktree pipeline as normal chat work.",
      },
      {
        id: "heartbeat-stop-clauses",
        title: "Heartbeat automations can stop when the goal is met",
        description:
          "Heartbeat automations can store an AI-evaluated stop clause, evaluate it after successful runs, and disable themselves with a recorded reason when the condition is satisfied.",
        details:
          "Completion policies now support natural-language stop conditions, dedicated background evaluation, visible completion results, timeout handling, stale-result guards, legacy-row defaults, and archive/read preservation so a stop check cannot silently undo user triage state.",
      },
      {
        id: "automation-composer-scheduling",
        title: "Automation creation understands natural prompts",
        description:
          "The composer can turn automation-style prompts into scheduled drafts, including intervals, daily/weekly timing, cron-like schedules, heartbeat targets, and review dialogs.",
        details:
          "Automation intent parsing now covers explicit and generated prompts, English and Italian stop/schedule phrasing, bounded fast-loop safety, draft review, source-thread handling, restored plan source metadata, inline editing from composer text, and stricter confirmation for LLM-generated automations.",
      },
      {
        id: "automation-reliability",
        title: "Scheduled runs are harder to lose or corrupt",
        description:
          "Automation scheduling, recovery, and run reconciliation were hardened so crashes, duplicate wakes, approval waits, stale cache updates, and cleanup failures are handled more predictably.",
        details:
          "The automation service now has occurrence dedupe, scheduler leases, crash replay, failed-run rollback, startup recovery, bounded completion-evaluation queues, recovery/lease observability, approval ownership re-checks, standalone worktree cleanup, equal-timestamp cache merging, and DST/long-downtime schedule coverage.",
      },
      {
        id: "file-attachments-and-previews",
        title: "Files attach, preview, and download more reliably",
        description:
          "Chat now supports generic file attachments alongside images, with better chips/cards, safer upload normalization, worktree-aware previews, and in-app local image downloads.",
        details:
          "File attachments now flow through contracts, upload storage, composer paste/drop, provider prompts, Kanban dispatch, recap/bootstrap surfaces, optimistic timeline rendering, caps/rollback, attachment-bearing plan follow-ups, explicit unsupported-file rejection, worktree-backed file preview roots, and blob-based download handling that keeps failed local image downloads inside Synara.",
      },
      {
        id: "provider-model-scoping",
        title: "Providers and models stay scoped to the right project",
        description:
          "OpenCode and Claude startup paths are more careful about cwd, model discovery, config scope, and sticky plan mode so new threads inherit less accidental state.",
        details:
          "OpenCode model discovery can fall back to `opencode models --verbose`, managed OpenCode/Kilo paths run in the request/session cwd, warm server reuse is scoped, file config is no longer replaced with synthetic empty config, OpenCode resume preserves cwd, and fresh Claude threads avoid inheriting plan mode from the previous active thread.",
      },
      {
        id: "chat-panels-and-thread-state",
        title: "Chats and side panels stay in sync",
        description:
          "Deleted chats disappear immediately, the Environment panel behaves better in constrained layouts, automation cards show up in the transcript, and file previews avoid extra full-thread subscriptions.",
        details:
          "Client projections now use delete tombstones and responsive archived bulk-delete updates, environment-panel open/close preferences survive chat switches, constrained/floating layouts stay calmer by default, thread automation summaries appear in the environment panel, created automation cards render in chat, and file preview routing avoids unnecessary full thread subscriptions.",
      },
      {
        id: "profile-skill-counts",
        title: "Profile skill counts reflect more real work",
        description:
          "Profile stats now count repeated `/skill` and `$skill` usage more accurately, including retained history that should still contribute to your local activity picture.",
        details:
          "Skill aggregation now includes retention-hidden threads while still excluding manually deleted data, counts repeated slash/dollar skill tokens inside one prompt, avoids double-counting structured references, and has regression coverage for retained threads and repeated skill invocation.",
      },
    ],
  },
  {
    version: "0.2.41",
    date: "Jun 17",
    features: [
      {
        id: "header-handoff-menu",
        title: "Hand off chats from the header again",
        description:
          "The chat header now has a compact Hand off menu, so you can start a provider handoff without hunting through the rest of the workspace.",
        details:
          "The header handoff action now offers only usable target providers, checks provider availability before creating the handoff thread, and keeps the action disabled while the current thread is busy or waiting on approvals/input.",
      },
      {
        id: "hidden-project-script-runner",
        title: "Project scripts stay out of the way",
        description:
          "Project action dialogs remain available, but the old inline script runner no longer crowds the chat header controls.",
        details:
          "Project script controls stay mounted for the shared Open-in/project-action dialog path, while the visible header play/chevron runner is hidden to keep the top bar focused.",
      },
    ],
  },
  {
    version: "0.2.4",
    date: "Jun 17",
    features: [
      {
        id: "restart-chat-restore",
        title: "Restarts bring you back to the right chat",
        description:
          "Synara now waits for one fresh server snapshot before giving up on a remembered chat route, so app restarts are less likely to dump you onto an empty fallback screen.",
        details:
          "Chat route restore now validates remembered thread/split routes against refreshed orchestration state, holds fallback while startup data is still empty, and has focused coverage for missing-thread and empty-startup recovery paths.",
      },
      {
        id: "provider-reenable-health",
        title: "Disabled providers recover more predictably",
        description:
          "Provider health refreshes now have regression coverage around re-enabling disabled providers, making settings changes less likely to leave stale unavailable states behind.",
        details:
          "Provider health and Pi adapter paths were tightened with coverage for disabled-provider re-enable behavior, while provider badges and menu icons were kept aligned with the refreshed availability state.",
      },
      {
        id: "cleaner-chat-header",
        title: "The chat header is quieter",
        description:
          "The old handoff shortcut has been removed from the chat header, leaving the main conversation controls easier to scan during active work.",
        details:
          "The chat header no longer renders the handoff action path, reducing duplicate top-bar controls and keeping project/thread actions focused on the surfaces that still own them.",
      },
    ],
  },
  {
    version: "0.2.3",
    date: "Jun 16",
    features: [
      {
        id: "smarter-profile-stats",
        title: "Your profile understands more of your work",
        description:
          "Synara now tracks richer local profile stats, including your most worked project, skill and agent usage, active hours, provider/model mix, and prompt activity.",
        details:
          "Profile stats now derive more signal from Synara's local projection database: most-worked project, prompt/thread activity, skill and agent usage, provider/model usage, reasoning patterns, active-hour windows, and token heatmap data are all represented in the profile contract and settings panel.",
      },
      {
        id: "pasted-text-cards",
        title: "Large pastes become cleaner composer cards",
        description:
          "Big pasted blocks now collapse into tidy attachment-style cards, keeping the composer readable while still letting you restore or remove the full text.",
        details:
          "Large pasted text blocks are serialized separately from the visible prompt, shown as compact cards in the composer, expandable in sent messages, and counted with line/character metadata so long prompts are easier to review.",
      },
      {
        id: "pasted-text-editing",
        title: "Pasted text survives message edits",
        description:
          "Editing a message now preserves pasted text blocks instead of dropping or flattening them, so larger prompts stay intact when you refine them.",
        details:
          "The composer draft, edit, assistant-selection, terminal-context, and WebSocket send paths now preserve structured pasted text blocks instead of folding them into fragile plain text. Focused tests cover pasted text, draft persistence, terminal context, timeline height, and edit behavior.",
      },
    ],
  },
  {
    version: "0.2.2",
    date: "Jun 14",
    features: [
      {
        id: "profile-and-personalization",
        title: "Your Synara profile has more personality",
        description:
          "Profile settings now include richer identity details, activity stats, and a cleaner editing flow so Synara feels more like your own workspace.",
        details:
          "This release adds profile stats aggregation, profile settings UI polish, activity heatmap refinements, avatar/profile editing updates, and focused coverage for the new profile data paths.",
      },
      {
        id: "soft-delete-retention",
        title: "Deleted threads get a safer recovery window",
        description:
          "Thread deletion now keeps soft-deleted data around long enough to avoid accidental loss while still letting cleanup happen predictably.",
        details:
          "Synara now tracks thread retention state explicitly, covers soft-delete cleanup behavior with server tests, and keeps deletion/recovery semantics more predictable for early WIP data.",
      },
      {
        id: "live-composer-edits",
        title: "Live composer edits stay visible per turn",
        description:
          "Composer changes made while a turn is running now stay attached to the right turn, reducing confusing stale text or hidden edits during active work.",
        details:
          "The chat route and composer state handling were tightened so live edits remain visible in the correct turn lifecycle without bleeding into unrelated transcript updates.",
      },
      {
        id: "release-test-stability",
        title: "Release checks are steadier",
        description:
          "The release test path now avoids known teardown and child-process timing traps, making full validation less likely to stall after tests have passed.",
        details:
          "Effect ACP child-process fixture tests now have explicit timeouts, and the server test script runs its Vitest files serially so the root Turbo test gate exits cleanly during release validation.",
      },
    ],
  },
  {
    version: "0.2.1",
    date: "Jun 14",
    features: [
      {
        id: "inline-file-comments",
        title: "File comments can ride along with your next message",
        description:
          "You can now leave focused line comments from composer and preview surfaces, then send them with the prompt so agents get clearer file-specific context.",
        details:
          "This release adds file-line comment boxes, summary chips, draft persistence, reference attachment handling, preview/editor entry points, chat timeline support, and focused tests for comment parsing, composer drafts, terminal context, kanban dispatch, and chat-view logic.",
      },
      {
        id: "active-turn-file-changes",
        title: "Live file changes stay scoped to the active turn",
        description:
          "The live changed-files panel now follows the turn that is actually running, avoiding stale or unrelated file edits when sessions overlap or recover.",
        details:
          "Provider runtime ingestion now carries active turn identity through Codex, Claude, checkpoint, and live-change paths. Chat selectors and composer change headers were tightened so tool/file rows from older turns do not masquerade as current live output.",
      },
      {
        id: "workspace-reference-recovery",
        title: "Partial workspace file references resolve more reliably",
        description:
          "Opening files from shortened or partial references is more forgiving, especially when assistant output mentions a file path without the full workspace prefix.",
        details:
          "Workspace file-system lookup now searches entries more deliberately, exposes shared server helpers, improves opener behavior, and adds coverage around partial references so previewing referenced files lands on the intended workspace item.",
      },
      {
        id: "restart-and-idle-recovery",
        title: "Restarted sessions are less likely to leave turns hanging",
        description:
          "After provider restarts, reconnects, or quiet ACP sessions, Synara does a better job of reconciling active turns and finishing idle work instead of getting stuck.",
        details:
          "Startup turn reconciliation, ACP idle watchdog handling, provider runtime ingestion, Cursor/Grok/OpenCode adapter event paths, command reactor cleanup, and shared thread summaries now work together to recover unfinished turns and surface stale runtime state more predictably.",
      },
    ],
  },
  {
    version: "0.2.0",
    date: "Jun 13",
    features: [
      {
        id: "secure-pdf-preview",
        title: "PDFs open safely inside Synara",
        description:
          "Local PDFs can now be previewed directly in the workspace pane with page navigation, zoom controls, selection-safe rendering, and hardened link handling.",
        details:
          "This release replaces browser iframe PDF handling with a pdf.js-powered viewer, authenticated local preview routes, workspace/scratch allowlists, sanitized annotation links, page reset behavior when switching files, fresh page proxies per document, and focused server/web tests for local image/PDF access and PDF navigation helpers.",
      },
      {
        id: "workspace-file-preview",
        title: "File preview is shared across chat and editor workspaces",
        description:
          "The right dock and editor workspace now use the same richer file preview surface, so browsing files, images, markdown, and PDFs feels more consistent.",
        details:
          "Synara now routes file preview through `WorkspaceFilePreview`, `PdfFilePreview`, shared preview headers, markdown/source selection references, workspace file openers, dock pane activation metadata, local preview URL helpers, and tighter file reference context-menu behavior.",
      },
      {
        id: "pi-plugin-routing",
        title: "Pi plugin sessions start in the right place",
        description:
          "Pi-backed plugin flows now route through Synara more reliably, discover model support better, and keep startup prompts attached to the correct provider session.",
        details:
          "The Pi adapter gained richer ACP handling, extension model discovery, cwd/session wiring, startup prompt routing, provider command reactor coverage, provider service safeguards, and an ACP mock agent so plugin startup, prompt forwarding, and provider state transitions are covered more directly.",
      },
      {
        id: "chat-startup-and-timeline",
        title: "Chat startup and timelines do less unnecessary work",
        description:
          "Opening busy chats should feel calmer: timeline ordering, transcript selection, collapsed turns, and sidebar-driven updates were tightened for the common path.",
        details:
          "This release optimizes chat view startup selectors, timeline ordering, settled-turn collapse fallback, message timeline height logic, transcript tail behavior, right-dock runtime activation, and route-level chat restoration with additional selector, timeline, and browser coverage.",
      },
      {
        id: "composer-shortcuts-and-markdown",
        title: "Composer and markdown interactions picked up useful polish",
        description:
          "Cmd+L now focuses the composer, markdown task lists render cleanly, inline mentions behave more predictably, and pending user-input panels are easier to scan.",
        details:
          "New keybinding metadata and tests cover the composer focus shortcut, while markdown task-list parsing, chat references, inline mention chips, composer banners, pending user-input panels, and shortcut-sheet entries received focused fixes.",
      },
      {
        id: "cursor-and-changed-files",
        title: "Cursor and changed-file views are easier to trust",
        description:
          "Cursor message ids are handled more carefully, changed files moved to a flatter UI path, and stale plan/sidebar indicators were cleaned up.",
        details:
          "Synara now preserves Cursor message identity more reliably, removes the older turn diff tree path, refines changed-file file-list rendering, fixes duplicate plan-mode icons and stale plan sidebar state, and hides inline project actions from the chat header where they created noise.",
      },
      {
        id: "preview-security-and-local-files",
        title: "Local previews have tighter safety rails",
        description:
          "Local image/PDF preview routes are more explicit about what can be opened, how auth applies, and when unsafe paths or URLs should be rejected.",
        details:
          "Server-side local preview handling now shares local preview file helpers, narrows CORS behavior for preview responses, covers local image routes, hardens scratch workspace path generation, and keeps external PDF links on an allowlisted path instead of trusting unsafe annotation URLs.",
      },
    ],
  },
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
      {
        id: "transcript-turn-stability",
        title: "Transcript turns collapse more reliably",
        description:
          "Long-running assistant work, collapsed turn rows, and transcript tail-follow behavior are steadier during active output and after reconnects.",
        details:
          "The timeline now falls back to the latest turn when visible turn ids are empty, fixes collapsed-turn and tail-jitter edge cases, and keeps scroll-follow logic scoped to real transcript messages instead of tool-only churn.",
      },
      {
        id: "browser-and-copy-flow",
        title: "Browser sessions and copy links feel smoother",
        description:
          "In-app browser sessions recover better, and copy-link flows now have cleaner behavior when moving between browser and chat contexts.",
        details:
          "Browser session handling, copy-link actions, local image preview state, and shared error-card behavior were tightened so browsing, previewing, and moving references into prompts produce fewer stale or duplicated states.",
      },
      {
        id: "settings-and-density",
        title: "Settings open faster and density is easier to tune",
        description:
          "Settings navigation, sidebar search, and UI density controls picked up polish so repeated configuration work feels lighter.",
        details:
          "Settings page open avoids extra streaming-tick re-renders, sidebar search deep links can jump directly to matching settings, UI density follow-ups refine sidebar and composer spacing, and shared project menus replace older bespoke editor picker code.",
      },
      {
        id: "editor-and-kanban-polish",
        title: "Editor and kanban workflows are cleaner",
        description:
          "Editor mode feedback, project picker reuse, kanban composer menus, and image preview handling all received focused follow-ups.",
        details:
          "This release fixes editor-mode production feedback, shares project menu picker behavior, splits kanban composer menu discovery from editor logic, and consolidates local image preview state across chat and editor views.",
      },
    ],
  },
  {
    version: "0.1.8",
    date: "Jun 11",
    features: [
      {
        id: "editor-workspace",
        title: "Editor workspace is built into chat",
        description:
          "You can now keep a project file workspace beside the conversation, inspect files, and move references into prompts without bouncing between tools.",
        details:
          "This release adds the editor workspace view, file reference selection state, syntax highlighting, project file-system APIs, and focused coverage for workspace entries, path containment, editor view state, and chat reference parsing.",
      },
      {
        id: "native-editor-launchers",
        title: "Open-in editor support is broader and prettier",
        description:
          "Ghostty, Terminal, JetBrains, Xcode, Zed, Cursor, VS Code, and other editor launchers now have better discovery, icons, and platform-specific launch behavior.",
        details:
          "Synara now discovers native editor apps and icons, caches icon assets server-side, exposes authenticated icon routes, and tightens macOS/Linux/Windows launcher handling, including Ghostty working-directory behavior and Linux desktop-entry matching.",
      },
      {
        id: "portable-skills",
        title: "Skills are unified across providers",
        description:
          "The settings skill catalog now understands provider roots and shared skill copies, so Codex, Claude, Cursor, and compatible providers show cleaner ownership instead of duplicate noise.",
        details:
          "A shared server-side skills catalog, provider prompt injection, provider discovery service updates, settings model, and provider icon chips now keep provider-specific and portable skills aligned across the UI.",
      },
      {
        id: "composer-and-chat-polish",
        title: "Composer, references, and diffs feel steadier",
        description:
          "Composer controls, inline chips, file references, markdown rendering, and diff navigation picked up tighter layout and interaction polish.",
        details:
          "The chat view now shares composer footer layout helpers, richer file-entry icons, code-selection actions, syntax highlighting, diff route search, improved diff toolbar/list behavior, and cleaner picker layout for model, trait, and open-in controls.",
      },
      {
        id: "provider-refresh-and-auth",
        title: "Provider status refreshes are less stale",
        description:
          "Codex auth overlays, provider status refreshes, and provider discovery invalidation now recover better after focus changes, settings updates, and native provider checks.",
        details:
          "The web app now refreshes provider auth/status on focus and root events, while the server-side provider discovery layer handles native skill and capability fallbacks more predictably.",
      },
      {
        id: "migration-and-terminal-hardening",
        title: "Older data and terminals recover more predictably",
        description:
          "Legacy migration trackers, pinned/sidechat reconciliation, terminal environment handling, and workspace path checks were tightened for early-WIP installs.",
        details:
          "Synara now reconciles legacy migration bookkeeping before running migrations, expands migration coverage, validates workspace real-path containment, and carries terminal environment updates through shared server and web contracts.",
      },
    ],
  },
  {
    version: "0.1.7",
    date: "Jun 10",
    features: [
      {
        id: "claude-fable-5",
        title: "Claude Fable 5 available to Claude and Cursor",
        description:
          "Claude Fable 5 now appears across the Claude and Cursor model paths, so you can pick the new model without hand-editing provider settings.",
        details:
          "The shared model contract, Cursor variant list, keybinding metadata, provider discovery invalidation, and model-picker coverage were updated so Claude and Cursor stay in sync when new supported models land.",
      },
      {
        id: "cursor-acp-discovery",
        title: "Cursor model discovery is smarter",
        description:
          "Cursor-backed sessions now discover ACP model support more reliably, refresh stale model lists, and recover better when the provider reports partial or invalid state.",
        details:
          "Cursor ACP support now has stronger parsing, refresh, health, and adapter handling, with tests for discovery fallbacks, stale cache invalidation, and provider health behavior.",
      },
      {
        id: "provider-usage-panels",
        title: "Provider usage is visible where you work",
        description:
          "Usage limits and pace now show up in the chat environment, settings, and compact controls for Codex, Claude, Cursor, and Gemini.",
        details:
          "Synara now reads provider credentials and usage data through shared server parsers, normalizes snapshots, stores cached values in SQLite, and renders reusable usage rows, progress tracks, line lists, and settings panels in the web app.",
      },
      {
        id: "composer-picker-polish",
        title: "Composer controls are easier to scan",
        description:
          "Model and options pickers are split more cleanly, empty threads keep the focused picker layout, and stacked composer panels have steadier sizing.",
        details:
          "The composer stack now uses shared panel content and sizing helpers, refreshed trait-picker behavior, tighter queued/live-change headers, and extra browser/unit coverage for compact controls and panel styles.",
      },
      {
        id: "windows-titlebar-and-packaging",
        title: "Desktop chrome and installers got sturdier",
        description:
          "Windows desktop builds now use a more reliable custom titlebar path, and Linux download metadata matches the current AppImage asset naming.",
        details:
          "The desktop app gained centralized Windows caption controls, top-bar gutter handling, preload IPC support, font-family cleanup, and backend Node option tests, while the marketing download page now points at the `-x64` AppImage naming used by current releases.",
      },
      {
        id: "stream-recovery-and-memory",
        title: "Long-running sessions recover under pressure",
        description:
          "Backend memory diagnostics, WebSocket backpressure handling, and live stream recovery were tightened so heavy sessions stay predictable.",
        details:
          "This release adds memory diagnostics, stream backpressure guards, buffered provider-runtime ingestion coverage, and Codex app-server recovery fixes to keep partial streams and reconnects from leaving the UI stale.",
      },
      {
        id: "message-and-sidebar-fixes",
        title: "Small UI fixes landed across chat and navigation",
        description:
          "Plugin mention icons stay correct after sending, sidebars and search palettes have sharper state, and chat/task rows picked up focused polish.",
        details:
          "Mention-chip icon logic, composer mention parsing, sidebar route metadata, search palette tests, active task cards, right-dock layout, root route chrome, and settings navigation all received focused fixes.",
      },
    ],
  },
  {
    version: "0.1.6",
    date: "Jun 9",
    features: [
      {
        id: "thread-markers",
        title: "Transcript markers make long chats easier to navigate",
        description:
          "You can now mark important transcript moments, jump back to them, and manage them from the Environment panel without losing your place in busy threads.",
        details:
          "Markers now round-trip through orchestration events, projection storage, migrations, shared validation helpers, transcript selection actions, highlighted markdown spans, marker-aware scrolling, and focused browser/unit coverage.",
      },
      {
        id: "link-favicons",
        title: "Links show real site identity",
        description:
          "AI response links, source lists, composer chips, and sent user bubbles now share the same link parsing path with website favicons instead of generic globe icons.",
        details:
          "Synara now caches site favicons server-side, serves authenticated favicon image URLs, recognizes bare domains in composer text, and keeps markdown link text aligned with the same medium-weight chip styling used while composing.",
      },
      {
        id: "local-server-environment",
        title: "Local dev servers are easier to spot",
        description:
          "The Environment panel can now show local servers tied to the current project, with clearer browser/terminal identity and controls for tracked project runs.",
        details:
          "The server now monitors listening processes with address-family metadata, tracks project-run ownership, syncs local server state over WebSocket/RPC contracts, and adds sidebar/project-run affordances for starting, viewing, and stopping dev servers.",
      },
      {
        id: "transcript-scroll-reliability",
        title: "Transcript scrolling is calmer",
        description:
          "Collapsed work sections no longer drag the transcript tail, marker navigation is more predictable, and thread rendering does less surprising work while sessions update.",
        details:
          "The timeline path now separates marker scroll behavior from live-output sticking, avoids retriggering tail scrolls for collapsed work disclosure changes, and has extra coverage around marker selection, rendering, and scrolling.",
      },
      {
        id: "orchestration-and-keybindings",
        title: "Small orchestration and shortcut fixes landed too",
        description:
          "Thread orchestration, terminal identity, recent view switching, retired-model shortcuts, and local-server cleanup picked up focused reliability fixes.",
        details:
          "This release tightens provider/runtime event projection, terminal visual identity, local-server process cleanup, recent-view key handling, and retired model picker shortcuts, with new tests for the affected contracts and stores.",
      },
    ],
  },
  {
    version: "0.1.5",
    date: "Jun 8",
    features: [
      {
        id: "desktop-update-packaging",
        title: "Desktop updates are packaged more reliably",
        description:
          "The macOS release path now has stronger artifact smoke checks, zip finalization helpers, and updater download coverage so new builds are easier to trust before they ship.",
        details:
          "Release tooling now validates Mac update artifacts, parses boolean environment flags consistently, and tests the resumable update downloader without the older update-feed cache layer. The README and release docs were refreshed around the current Synara desktop flow too.",
      },
      {
        id: "diff-panel-refactor",
        title: "The diff panel is easier to navigate",
        description:
          "Diff review now has a cleaner toolbar, file list, jump menu, and patch viewport so repository and turn changes are easier to scan without losing context.",
        details:
          "The large diff panel was split into focused components with explicit repo-vs-turn view logic, shared selectors, searchable file filtering, and tests for the new source-resolution behavior.",
      },
      {
        id: "queued-plan-dispatch",
        title: "Queued chat turns stay chat turns",
        description:
          "Queued follow-ups now preserve their own mode and attachments even when the live composer is sitting in a plan follow-up state.",
        details:
          "Queue draining now dispatches the queued turn payload directly, keeps in-progress composer drafts intact, and has browser coverage for plan-mode threads with pending follow-ups and image attachments.",
      },
      {
        id: "composer-stack-polish",
        title: "Composer panels line up cleanly",
        description:
          "Plan activity, queued follow-ups, and live file-change panels now share one frame style above the composer, with consistent width, borders, radius, and dark-mode opacity.",
        details:
          "The stacked composer chrome now flows through a shared panel wrapper and rail sizing token, while the file-change strip only appears for active turns that actually contain provider file edits.",
      },
      {
        id: "markdown-and-menu-icons",
        title: "Markdown and mention menus got sharper",
        description:
          "Chat markdown spacing, composer command selection, plugin discovery, file icons, and mention rendering were tightened so selected references look the same before and after sending.",
        details:
          "Provider discovery now normalizes aliases and built-in metadata more carefully, command menu grouping is simpler, markdown blocks have better visual rhythm, and sent user bubbles preserve the selected file/plugin icon instead of falling back to generic text.",
      },
    ],
  },
  {
    version: "0.1.4",
    date: "Jun 7",
    features: [
      {
        id: "workspace-pinning-depth",
        title: "Important work can stay pinned",
        description:
          "Projects, threads, and specific transcript messages can now be pinned so the context you keep returning to stays close at hand across sessions.",
        details:
          "Pin state is now projected through the orchestration model, stored in dedicated persistence columns, reconciled for older databases, and shared with focused client stores so sidebar ordering, project rows, and thread detail all agree after reloads.",
      },
      {
        id: "environment-memory",
        title: "Thread context has a memory shelf",
        description:
          "The environment panel now carries pinned messages and editable notes, giving long-running chats a durable place for decisions, constraints, and useful references.",
        details:
          "Pinned message actions round-trip through server commands and snapshots, while thread notes autosave through the same projected thread detail path. This keeps the side panel useful without turning the transcript itself into a scratchpad.",
      },
      {
        id: "recent-view-switcher",
        title: "Jump between recent views faster",
        description:
          "A new recent-view switcher lets you move through recent chats, terminals, and workspace surfaces with keyboard-first navigation and visible keycap hints.",
        details:
          "Recent views are tracked in a dedicated store, activated through shared route logic, and covered by browser and unit tests so switching does not lose terminal state or collide with existing global shortcuts.",
      },
      {
        id: "composer-mentions-drafts",
        title: "Composer references behave better",
        description:
          "Mention chips, draft restoration, queued composer headers, picker sizing, and empty-chat controls were cleaned up so references stay readable while you build prompts.",
        details:
          "Mention parsing now has shared helpers and tests, composer drafts keep stronger thread/project references, and compact controls use consistent iconography across the empty state and active chat surface.",
      },
      {
        id: "resumable-desktop-updates",
        title: "Desktop updates can resume",
        description:
          "The desktop updater now has resumable download infrastructure with coverage for partial files, retries, checksum-style state, and release browser test fixes.",
        details:
          "The update downloader writes through a dedicated resumable path, validates persisted metadata, handles interrupted ranges, and is tested separately from the Electron main process wiring so future updater changes have a sturdier base.",
      },
      {
        id: "git-action-guardrails",
        title: "Git actions know when pull is available",
        description:
          "Git action controls now surface pull availability more accurately and avoid offering branch actions that cannot safely run for the current repository state.",
        details:
          "The Git core contract, broadcaster, React query helpers, and UI control logic now carry pull availability together, so action buttons line up with upstream/behind checks instead of guessing locally in the component.",
      },
      {
        id: "claude-terminal-reliability",
        title: "Runtime failures are easier to survive",
        description:
          "External Claude shutdowns, terminal cleanup, websocket RPC errors, and provider session recovery picked up extra guards for reconnects and interrupted work.",
        details:
          "Claude SIGTERM from outside Synara is treated as a benign suspend path, terminal process cleanup has stronger tests, and websocket RPC failure handling is less likely to leave the UI believing a request is still in flight.",
      },
      {
        id: "migration-and-release-hardening",
        title: "Migrations and release checks got sharper",
        description:
          "Pinned-state migrations, snapshot projection tests, browser release tests, shortcut tests, and shared pinning logic were expanded to keep this deeper state model predictable.",
        details:
          "New migrations cover pinned messages, thread notes, and project pins; legacy pinned-thread reconciliation was tightened; and the release suite now exercises the new state through contracts, server projection, shared helpers, and web UI logic.",
      },
    ],
  },
  {
    version: "0.1.3",
    date: "Jun 5",
    features: [
      {
        id: "session-side-panel-clarity",
        title: "The chat side panel is clearer",
        description:
          "Thread activity, agent detail rows, environment controls, Git actions, branch controls, and queued composer state were tightened so the main chat and side panel stay easier to scan during busy sessions.",
      },
      {
        id: "thread-recap-panel",
        title: "Long chats can be recapped in place",
        description:
          "Synara can now generate and cache thread recaps, show current-state context in the chat environment, and reuse provider-backed recap generation without making the transcript harder to follow.",
      },
      {
        id: "diff-totals-performance",
        title: "Large diffs do less duplicate work",
        description:
          "Repo diff totals are computed once for the active chat and shared between the header and environment panel, with memoized patch stats to avoid re-parsing the same large diff during live updates.",
      },
      {
        id: "archived-delete-cleanup",
        title: "Archived cleanup is more immediate",
        description:
          "Deleting archived threads now goes through one shared client path, removes rows optimistically, batches worktree-linked deletes, and reconciles once with the latest server snapshot.",
      },
      {
        id: "terminal-and-transcript-guards",
        title: "Terminals and transcripts are safer under load",
        description:
          "Terminal runtime cleanup, provider activity ingestion, transcript rendering, and session handoff logic picked up extra safeguards for reconnects, shell summaries, agent activity, and active task rendering.",
      },
      {
        id: "desktop-update-polish",
        title: "Desktop update prompts are quieter",
        description:
          "Background update polling no longer exposes a manual check button at the wrong time, update state is restored more predictably, and production builds keep source maps off unless a diagnostic release opts in.",
      },
      {
        id: "release-readiness-fixes",
        title: "Small release-readiness fixes landed too",
        description:
          "Image attachment expectations, optional callback typing, recap test doubles, composer spacing, reference chips, and queued row styling were aligned with the current UI so the final check suite stays green.",
      },
    ],
  },
  {
    version: "0.1.2",
    date: "Jun 4",
    features: [
      {
        id: "lighter-terminals",
        title: "Terminals are lighter",
        description:
          "Terminal output now does less work end-to-end: batching, renderer acknowledgements, smarter backpressure, cheaper history updates, and more faithful reconnect replay keep busy terminals lighter under noisy commands and long-running TUIs.",
      },
      {
        id: "terminal-workspace-and-appearance",
        title: "Terminal workspaces feel cleaner",
        description:
          "Terminal-only workspaces skip hidden chat work, panes move between layouts without remount churn, close prompts only appear when a tab is active or needs attention, and terminal font/color settings now follow the active theme.",
      },
      {
        id: "opencode-startup-reliability",
        title: "OpenCode starts faster and fails louder",
        description:
          "Local OpenCode servers are pooled for recent sessions, startup waits longer before timing out, session creation runs alongside inventory discovery, and failure details now include redacted command output instead of vague startup errors.",
      },
      {
        id: "provider-health-stability",
        title: "Provider health checks are less jumpy",
        description:
          "Slow Claude and OpenCode probes get longer timeouts, transient command timeouts no longer make a previously ready provider look broken, and Claude auth refreshes invalidate cached subscription state.",
      },
      {
        id: "stale-claude-resume-recovery",
        title: "Claude resumes recover from stale native sessions",
        description:
          "When Claude reports a missing conversation id, Synara clears the stale resume cursor, recreates the provider session, and retries with transcript context instead of leaving the turn failed.",
      },
      {
        id: "desktop-update-manual-fallback",
        title: "Desktop updates now have a manual escape hatch",
        description:
          "If an in-app install silently fails, Synara restarts the backend, resumes update polling, deduplicates error toasts, and points you at the exact GitHub release page for a manual download.",
      },
      {
        id: "mac-desktop-chrome-alignment",
        title: "macOS desktop chrome stays aligned",
        description:
          "Traffic-light placement and renderer gutter spacing now share one geometry helper and react to Electron zoom changes, keeping top-bar controls lined up across chat, settings, and workspace views.",
      },
      {
        id: "settings-appearance-refresh",
        title: "Settings and appearance controls are easier to scan",
        description:
          "Theme selection moved to a segmented control, settings rows share tighter typography, provider update failures can expose a copyable manual command, and custom binary-path confirmations survive restarts.",
      },
      {
        id: "agent-task-activity-rendering",
        title: "Agent task activity is easier to follow",
        description:
          "OpenCode task child sessions and newer shell-step events now flow into Synara's activity timeline, while generic agent task rows keep their useful prompt and result text instead of disappearing or showing wrapper noise.",
      },
      {
        id: "transport-reconnect-events",
        title: "Reconnect state is visible to UI runtimes",
        description:
          "The web transport now publishes local WebSocket state changes, giving terminal recovery and other renderer code a cleaner signal when the server reconnects or closes.",
      },
    ],
  },
  {
    version: "0.1.1",
    date: "Jun 4",
    features: [
      {
        id: "opencode-provider-depth",
        title: "OpenCode support is much deeper",
        description:
          "OpenCode startup, model discovery, command discovery, server connection options, and experimental WebSocket mode now flow through the same settings and runtime paths as the rest of Synara.",
      },
      {
        id: "opencode-command-discovery-settings",
        title: "Slash commands respect your OpenCode setup",
        description:
          "Composer slash-command discovery now uses the configured OpenCode binary, server URL, password state, and WebSocket mode, so command lists match the runtime you actually selected.",
      },
      {
        id: "desktop-update-recovery",
        title: "Desktop updates are harder to get stuck",
        description:
          "The updater now caches GitHub release metadata, preserves actionable update state across transient failures, detects stalled downloads, and clears stale same-version update payloads more deliberately.",
      },
      {
        id: "chat-chrome-refresh",
        title: "The chat surface feels tighter",
        description:
          "Composer padding, button spacing, picker sizing, panel headers, banners, dock surfaces, and chat chrome were tuned so the main workspace reads cleaner without losing controls.",
      },
      {
        id: "desktop-window-polish",
        title: "Desktop chrome fits the OS better",
        description:
          "macOS traffic-light spacing, sidebar seams, Electron card borders, motion, and titlebar controls were refined so the app frame feels more native on desktop.",
      },
      {
        id: "markdown-and-transcript-performance",
        title: "Large chats do less unnecessary work",
        description:
          "Markdown parsing is deferred more carefully, pending-interaction state is derived in one place, and transcript/session rendering avoids extra churn during busy or long-running chats.",
      },
      {
        id: "settings-back-navigation",
        title: "Settings back navigation lands in the right place",
        description:
          "The Settings sidebar back button now restores the last valid chat route, falls back to the newest live thread when needed, and drops stale split-view routes before navigating.",
      },
      {
        id: "sidebar-section-toggles",
        title: "Chats can be hidden",
        description:
          "A new sidebar section toggle lets you hide the standalone Chats footer list while keeping Projects available.",
      },
      {
        id: "legacy-database-repairs",
        title: "Imported legacy databases recover missing columns",
        description:
          "Fresh repair migrations reconcile older imported migration trackers that skipped Synara's sidechat-source or pinned-thread columns, preventing startup crashes in those upgraded histories.",
      },
      {
        id: "opencode-visual-polish",
        title: "OpenCode looks better in dark mode",
        description:
          "The OpenCode provider icon now switches to a clearer reversed asset in dark mode, with sidebar and provider picker styling adjusted around it.",
      },
      {
        id: "settings-surface-cleanup",
        title: "Settings are easier to scan",
        description:
          "Repeated boolean settings were consolidated into a shared row pattern, provider install rows got cleaner reset behavior, and OpenCode-specific controls sit with the rest of provider tools.",
      },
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
      {
        id: "desktop-platform-polish",
        title: "Desktop startup feels more native",
        description:
          "Windows now hydrates the desktop environment from the registry so provider CLIs are found reliably, macOS keeps Liquid Glass styling only where it belongs, and older Macs get a rounded dock icon without breaking Tahoe.",
      },
      {
        id: "dock-state-recovery",
        title: "Right dock and saved UI state are sturdier",
        description:
          "Recovered browser, dock, sidechat, split-view, and panel state is now validated before use, preventing stale or corrupted localStorage from crashing the workspace.",
      },
      {
        id: "composer-picker-refresh",
        title: "Composer pickers are cleaner",
        description:
          "The traits picker and shared menu styling were refreshed with a tighter layout, clearer selection states, and a calmer feel across model and composer controls.",
      },
      {
        id: "provider-runtime-fixes",
        title: "Provider runtime noise is reduced",
        description:
          "Claude thinking-token telemetry no longer floods the timeline, provider task warnings are deduplicated more carefully, and Codex home overlays avoid stale SQLite sidecar files during startup.",
      },
      {
        id: "daily-polish",
        title: "Small workflow details got sharper",
        description:
          "Context meter labels, edit actions, completion separators, Git controls, diff routing, desktop update retry state, and shortcut handling all picked up focused fixes for smoother day-to-day sessions.",
      },
    ],
  },
  {
    version: "0.0.50",
    date: "May 28",
    features: [
      {
        id: "claude-opus-4-8",
        title: "Claude Opus 4.8 is available",
        description: "Synara now includes Claude Opus 4.8 in the Claude model picker.",
      },
    ],
  },
  {
    version: "0.0.49",
    date: "May 23",
    features: [
      {
        id: "grok-build-discovery",
        title: "Grok Build models stay current",
        description:
          "Grok model discovery now combines the CLI with xAI language-model metadata, including API aliases, so Grok Build and code-fast variants appear in the picker without waiting for another manual app update.",
      },
      {
        id: "provider-picker-readiness",
        title: "Provider choices wait for real readiness",
        description:
          "The provider picker no longer treats unknown provider status as usable. Providers stay in a checking state until Synara has confirmed that the local runtime is available and authenticated.",
      },
      {
        id: "desktop-shutdown-recovery",
        title: "Desktop shutdown is calmer",
        description:
          "The desktop backend now shuts down more deliberately on quit, reducing noisy restarts and preserving a cleaner thread sync path when the app is closing.",
      },
      {
        id: "faster-large-history-sync",
        title: "Large histories sync with less work",
        description:
          "Snapshot queries, checkpoint reads, and transcript updates picked up more focused data paths, keeping busy workspaces lighter when sessions reconnect or histories grow.",
      },
      {
        id: "diff-and-transcript-polish",
        title: "Diffs and transcripts feel steadier",
        description:
          "Whitespace diff controls, thread title updates, copy metadata, and live transcript rows received targeted fixes so common review and resume flows update more predictably.",
      },
    ],
  },
  {
    version: "0.0.48",
    date: "May 21",
    features: [
      {
        id: "grok-provider-headline",
        title: "Grok joins Synara",
        description:
          "Pick Grok as a first-class coding provider with ACP-backed sessions, model selection, approval handling, resume support, provider health checks, settings, icons, and handoff wired through the same app surfaces as the rest of your agents.",
      },
      {
        id: "provider-fallbacks-and-menus",
        title: "Provider fallbacks and desktop menus behave better",
        description:
          "Provider startup and recovery paths are more forgiving when preferred runtimes are unavailable, and desktop menu shortcuts now line up more reliably with the active workspace.",
      },
      {
        id: "snapshot-memory-caps",
        title: "Large histories stay lighter",
        description:
          "Snapshot hydration, diagnostics, and capped history paths now do less unnecessary work, reducing memory pressure when busy sessions or large workspaces reconnect.",
      },
      {
        id: "pi-and-opencode-polish",
        title: "Pi and OpenCode edge cases are smoother",
        description:
          "Pi aborts now read as interruptions, thinking levels are clamped more safely, live sidebar updates are steadier, and OpenCode/provider update handling picked up targeted reliability fixes.",
      },
      {
        id: "rpc-input-answer-preservation",
        title: "Answers survive the RPC hop",
        description:
          "User-input answers are preserved through the JSON-RPC codec, which keeps pending provider questions from losing their payload as they move between the app and server.",
      },
    ],
  },
  {
    version: "0.0.47",
    date: "May 15",
    features: [
      {
        id: "pi-provider-headline",
        title: "Pi gets a much sturdier seat at the table",
        description:
          "Pi provider sessions now benefit from tighter lifecycle handling, clearer extension-limit warnings, and provider probes that respect the binaries configured in settings.",
      },
      {
        id: "provider-auto-updates",
        title: "Providers can keep themselves fresher",
        description:
          "Provider auto-update plumbing landed across the app, making it easier to keep agent runtimes current without turning setup and maintenance into a separate chore.",
      },
      {
        id: "create-pr-availability",
        title: "Create PR only appears when it can actually work",
        description:
          "Create-PR actions now check upstream branch and availability state more carefully, so the UI is quieter until the repository is ready for a real pull request.",
      },
      {
        id: "pending-input-recovery",
        title: "Pending questions stop advancing at the wrong time",
        description:
          "Pending user-input auto-advance now cancels on question changes and in-flight responses, reducing stale answers and empty submissions in interrupted provider flows.",
      },
      {
        id: "git-and-transcript-polish",
        title: "Git status and provider transcripts read cleaner",
        description:
          "Git status refreshes, pull-error messaging, Kilo/OpenCode transcript handling, repo diff scopes, and provider install docs links all picked up focused reliability polish.",
      },
    ],
  },
  {
    version: "0.0.46",
    date: "May 13",
    features: [
      {
        id: "attachment-previews-stay-visible",
        title: "Image attachments stay visible after sending",
        description:
          "Persisted image previews now load through the same reliable byte-serving path as local generated images, fixing the brief preview flash followed by broken attachment thumbnails.",
      },
      {
        id: "kilo-code-provider",
        title: "Kilo Code joins the provider lineup",
        description:
          "Synara can now launch and monitor Kilo Code sessions alongside Codex, Claude, Cursor, OpenCode, and Gemini, with health checks, settings, mentions, handoff, and model compatibility wired through the app.",
      },
      {
        id: "provider-ordering",
        title: "Provider order is now yours to arrange",
        description:
          "The settings screen now lets you drag providers into the order that fits your workflow, and the composer, sidebar, search palette, and plugin surfaces follow the same custom ordering.",
      },
      {
        id: "opencode-snapshot-cleanup",
        title: "Cleaner OpenCode and Kilo transcript updates",
        description:
          "Synthetic snapshot progress is filtered more carefully, so restored or refreshed provider output avoids repeating internal progress text while keeping real assistant activity intact.",
      },
      {
        id: "diff-header-totals",
        title: "Diff totals are easier to trust at a glance",
        description:
          "The chat header now owns unified diff totals, keeping added and removed line counts consistent between the header and diff panel as content refreshes.",
      },
    ],
  },
  {
    version: "0.0.45",
    date: "May 12",
    features: [
      {
        id: "opencode-latest-events",
        title: "OpenCode sessions understand the latest event stream",
        description:
          "Synara now tracks the newer OpenCode SDK session events, keeps titles fresher, and has much deeper coverage around OpenCode startup, output, and recovery flows.",
      },
      {
        id: "turn-recovery-stability",
        title: "Interrupted turns recover more predictably",
        description:
          "Ready and idle transitions now clear or restore turn state more carefully, reducing stuck busy states after reconnects, restarts, and partial provider streams.",
      },
      {
        id: "cursor-live-model-options",
        title: "Cursor model choices follow live ACP metadata",
        description:
          "Cursor model selection now normalizes against the provider's current ACP options instead of relying on stale context traits, so the composer better matches what Cursor can actually run.",
      },
      {
        id: "diff-and-pinned-state",
        title: "Diff and pinned-thread state stay in sync",
        description:
          "Projection, sidebar, and store updates now carry pinned-thread metadata through the app, while the diff panel handles refreshed content with fewer display glitches.",
      },
      {
        id: "quieter-git-keybinding-polish",
        title: "Small workflow polish for Git and keybindings",
        description:
          "Git summaries are clearer for rename-like moves into untracked folders, and routine keybinding reloads no longer pop a success toast every time they quietly refresh.",
      },
    ],
  },
  {
    version: "0.0.44",
    date: "May 10",
    features: [
      {
        id: "codex-generated-images",
        title: "Codex image generation now renders in chat",
        description:
          "Generated images from Codex are captured as local artifacts, rendered inline in assistant messages, and include expand and download controls without dragging bulky base64 payloads through the transcript.",
      },
      {
        id: "secure-local-image-route",
        title: "Generated images use a safer local route",
        description:
          "Synara now serves generated files through a dedicated local-image endpoint with MIME checks, workspace-aware path resolution, and Codex generated_images allowlists for both the normal home and desktop overlay home.",
      },
      {
        id: "provider-favorites",
        title: "Provider favorites are quicker to manage",
        description:
          "The provider model picker gained native favorite toggles and cleaner context-menu separators, making large Codex, Cursor, and OpenCode model lists easier to shape around the models you actually use.",
      },
      {
        id: "thread-retention-cleanup",
        title: "Old inactive threads hide after seven days",
        description:
          "The retention job now hides stale inactive threads from the app in batches, publishes maintenance progress, and protects running work and approvals while keeping database history available for long-term stats.",
      },
      {
        id: "websocket-and-server-polish",
        title: "Transport and server edges are steadier",
        description:
          "WebSocket HTTP URL helpers, lifecycle events, provider runtime ingestion, and chat-route plumbing were tightened so generated artifacts and cleanup events move through the app more predictably.",
      },
    ],
  },
  {
    version: "0.0.43",
    date: "May 9",
    features: [
      {
        id: "cursor-provider",
        title: "Cursor is now a first-class Synara provider",
        description:
          "Run Cursor CLI sessions directly from Synara with ACP-backed startup, model discovery, existing-chat resume, handoff, and provider health checks alongside Codex and OpenCode.",
      },
      {
        id: "effect-acp-runtime",
        title: "New Effect TS ACP runtime",
        description:
          "The new Effect TS ACP package owns generated schemas, JSON-RPC transport, client and agent helpers, terminal release handling, and protocol tests so provider integrations have a sturdier core.",
      },
      {
        id: "effect-websocket-server",
        title: "The server moved onto Effect RPC",
        description:
          "WebSocket routing, auth, readiness, settings, environment, git status, and orchestration flows were rebuilt around Effect services so reconnects and failure paths stay more predictable.",
      },
      {
        id: "cursor-streaming-polish",
        title: "Cursor output is easier to read and resume",
        description:
          "Cursor reasoning, tool progress, usage events, plan updates, composer behavior, and model-selection compatibility now render more consistently across fresh and resumed threads.",
      },
      {
        id: "sidebar-and-task-polish",
        title: "Busy sessions stay calmer",
        description:
          "Sidebar project recovery, visible-thread PR lookups, task banner resizing, stale target repair, sidechat split handling, and compact chat controls were tightened for heavier day-to-day use.",
      },
    ],
  },
  {
    version: "0.0.41",
    date: "May 2",
    features: [
      {
        id: "sidechat-threads",
        title: "Sidechat threads are easier to track",
        description:
          "Sidechat source metadata now flows through projections, filters, and snapshots so secondary threads stay easier to separate from the main conversation.",
      },
      {
        id: "desktop-startup-window",
        title: "Desktop startup feels faster",
        description:
          "Packaged desktop builds now open the app window before backend readiness finishes, reducing the blank-start feeling while services come online.",
      },
      {
        id: "git-commit-push-action",
        title: "Git gained commit and push",
        description:
          "The Git actions menu can now commit current work and push it from Synara, keeping the common release and handoff flow closer to the chat.",
      },
      {
        id: "task-and-approval-polish",
        title: "Task controls are clearer",
        description:
          "Active task controls were tightened, and approval counts are now separated from user input requests so pending work is easier to read at a glance.",
      },
    ],
  },
  {
    version: "0.0.40",
    date: "Apr 29",
    features: [
      {
        id: "visible-browser-use-webview",
        title: "Browser-use now drives the visible browser",
        description:
          "The desktop browser and browser-use tools now share the same visible webview, so automation, screenshots, navigation, and manual browsing stay in sync instead of racing separate hidden pages.",
      },
      {
        id: "browser-panel-polish",
        title: "The browser panel is steadier",
        description:
          "Browser resizing, overlay handling, tab controls, screenshot actions, and browser-use panel requests were tightened while keeping the browser from reopening by default.",
      },
      {
        id: "plan-markdown-actions",
        title: "Plans are easier to export",
        description:
          "Proposed plans now share one compact action set for copying markdown, saving into a `.plan` workspace folder, or exporting a markdown file through the desktop save dialog.",
      },
      {
        id: "split-pane-maximize",
        title: "Split panes expand predictably",
        description:
          "Expanding a chat pane now opens that selected chat as the single full-screen surface, closing the rest of the split layout.",
      },
      {
        id: "git-branch-pr-flow",
        title: "Git flows are smoother",
        description:
          "The Git menu now includes branch creation with Synara-style names, and PR creation can recover from GitHub duplicate-PR responses by reusing the existing open pull request.",
      },
      {
        id: "legacy-import-recovery",
        title: "Legacy imports heal themselves",
        description:
          "A new migration reconciles older imported databases whose migration history skipped required schema changes, preventing missing-column crashes after import.",
      },
      {
        id: "runtime-idle-cleanup",
        title: "Idle sessions clean up after themselves",
        description:
          "Provider runtimes and Codex discovery sessions now stop after idle periods, while active turns and pending approvals remain protected from premature shutdown.",
      },
      {
        id: "assistant-stream-stability",
        title: "Streaming output lands in the right message",
        description:
          "Assistant turn ingestion now prefers existing completed item IDs when possible, reducing placeholder duplication and keeping streamed assistant text attached to the intended message.",
      },
      {
        id: "diff-copy-and-thread-details",
        title: "Small workflow polish landed",
        description:
          "Diff views can copy the full patch directly, terminal-started chats get a clearer header icon, sidebar titles truncate more cleanly, and long transcripts cap normalized messages for lighter rendering.",
      },
    ],
  },
  {
    version: "0.0.39",
    date: "Apr 28",
    features: [
      {
        id: "split-chat-drag-drop",
        title: "Split chats are easier to arrange",
        description:
          "Split chat panes now support direct drag-and-drop, cross-project drops, and safer orphan handling so multi-chat layouts stay easier to build and recover.",
      },
      {
        id: "split-chat-routing-stability",
        title: "Split chat navigation is steadier",
        description:
          "Split chat activation, route restore, sidebar grouping, and thread subscriptions were tightened so opening and switching chats feels more predictable.",
      },
      {
        id: "opencode-task-events",
        title: "OpenCode tasks show live progress",
        description:
          "OpenCode todo events now flow into Synara as active task updates, with a compact banner option for keeping current work visible without taking over the chat.",
      },
      {
        id: "opencode-model-favourites",
        title: "OpenCode models can be favourited",
        description:
          "The model picker now supports OpenCode favourites, making preferred models quicker to find across larger provider model lists.",
      },
      {
        id: "opencode-context-usage",
        title: "OpenCode context usage is tracked",
        description:
          "OpenCode sessions now report context usage more consistently, giving Synara better runtime visibility as conversations grow.",
      },
      {
        id: "production-debug-flags",
        title: "Debug controls stay out of production",
        description:
          "Debug feature flags are now hidden behind local opt-in behavior, keeping production sidebars cleaner while preserving developer-only controls.",
      },
    ],
  },
  {
    version: "0.0.38",
    date: "Apr 26",
    features: [
      {
        id: "cursor-provider",
        title: "Cursor CLI support landed",
        description:
          "Cursor is now available as a provider, with ACP sessions, model discovery, existing chats, handoff, shortcuts, and git text generation wired into Synara.",
      },
      {
        id: "chatgpt-voice-transcription",
        title: "Voice transcription is scoped more carefully",
        description:
          "Voice transcription now stays on ChatGPT sessions, avoiding confusing provider mismatches while keeping dictation available where it is supported.",
      },
      {
        id: "api-key-voice-transcription",
        title: "Voice transcription setup is smoother",
        description:
          "Voice transcription setup was tightened so spoken prompts can flow into the composer more reliably in supported ChatGPT sessions.",
      },
      {
        id: "composer-mention-labels",
        title: "Mentions keep their names",
        description:
          "Composer replacements now preserve mention labels, so referenced files, apps, and tools remain readable after the prompt text is normalized.",
      },
      {
        id: "plugin-mentions",
        title: "Plugin mentions are handled in prompts",
        description:
          "Plugin references can now flow through composer prompts cleanly, making connected-tool context less brittle when you hand work to an agent.",
      },
      {
        id: "toast-feature-flags",
        title: "Toast behavior can be feature-flagged",
        description:
          "Toast notifications picked up feature-flag wiring, giving Synara a safer way to roll notification changes forward or back.",
      },
      {
        id: "desktop-bridge-reconnects",
        title: "Desktop reconnects are steadier",
        description:
          "The desktop bridge now refreshes reconnects more reliably and preserves the workspace home directory, reducing drift after desktop runtime restarts.",
      },
    ],
  },
  {
    version: "0.0.37",
    date: "Apr 25",
    features: [
      {
        id: "branch-switch-recovery",
        title: "Branch switching is much safer",
        description:
          "Synara now handles messy branch switches with clearer recovery actions, recreated stashes, unpublished branch publishing, and stronger checks around conflicts and local work.",
      },
      {
        id: "plan-mode-proposals",
        title: "Plan mode proposals show up properly",
        description:
          "Proposed plans from providers are now parsed and surfaced as first-class UI state, so planning turns feel more predictable instead of blending into ordinary assistant output.",
      },
      {
        id: "desktop-navigation-controls",
        title: "Desktop navigation controls landed",
        description:
          "The desktop app now has app-level back and forward navigation controls, making it easier to move around Synara without losing your place.",
      },
      {
        id: "sidebar-sort-stability",
        title: "Sidebar ordering stays put",
        description:
          "Stored sidebar sort preferences are preserved on load, fixing cases where project and thread ordering could unexpectedly reset.",
      },
      {
        id: "font-consistency",
        title: "Fonts are more consistent",
        description:
          "Theme and chat font handling now share one normalization path, tightening up typography across the chat UI, model controls, and theme settings.",
      },
    ],
  },
  {
    version: "0.0.36",
    date: "Apr 24",
    features: [
      {
        id: "gpt-5-5-available",
        title: "GPT-5.5 is available",
        description:
          "GPT-5.5 is now in the model picker with the right default reasoning behavior, so you can move new Codex sessions onto the latest model directly from Synara.",
      },
      {
        id: "opencode-provider",
        title: "OpenCode support is here",
        description:
          "OpenCode is now available as a provider, with runtime model discovery, session handling, provider settings, model search, variants, agents, and git text generation wired into the app.",
      },
      {
        id: "model-picker-search-polish",
        title: "Model search feels faster",
        description:
          "Large OpenCode model lists now get provider-aware search, clearer labels, automatic search focus, arrow-key navigation, and tighter picker clipping.",
      },
      {
        id: "turn-start-diffs",
        title: "Diffs now start from the turn",
        description:
          "Turn diffs use turn-start checkpoints, making changed-file views line up more closely with what the agent actually changed in the current turn.",
      },
      {
        id: "chat-markdown-math",
        title: "Chat markdown is smarter",
        description:
          "Math rendering was added to chat markdown, while literal dollar amounts stay intact so normal prices and currency snippets do not get misread as formulas.",
      },
      {
        id: "theme-and-release-polish",
        title: "More polish around search and releases",
        description:
          "Sidebar theme search, release verification, Windows signing config, and a handful of provider/model edge cases were tightened up for a smoother build and update path.",
      },
    ],
  },
  {
    version: "0.0.35",
    date: "Apr 22",
    features: [
      {
        id: "project-import-path-browsing",
        title: "🗂️ Project import browsing got smarter",
        description:
          "The import palette can now browse nearby paths more directly, helping you find and open the right project location with less guesswork.",
      },
      {
        id: "provider-usage-in-branch-toolbar",
        title: "📊 Provider usage is visible in-context",
        description:
          "The branch toolbar now surfaces provider usage snapshots, making it easier to keep an eye on current usage without leaving your working view.",
      },
      {
        id: "desktop-boot-splash-screen",
        title: "🚀 Desktop startup feels clearer",
        description:
          "Synara now shows a proper splash screen while the desktop backend spins up, so launch feels intentional instead of looking briefly stalled.",
      },
      {
        id: "provider-capability-and-theme-polish",
        title: "🎛️ Better provider and theme polish",
        description:
          "Model capability handling, theme editing, and related picker behavior were tightened up so settings feel more consistent and trustworthy.",
      },
      {
        id: "desktop-release-reliability",
        title: "🛠️ Desktop release plumbing is sturdier",
        description:
          "Startup readiness checks, desktop packaging config, and platform entitlements were refined to make desktop builds and app boot more reliable.",
      },
    ],
  },
  {
    version: "0.0.34",
    date: "Apr 21",
    features: [
      {
        id: "theme-pack-editor",
        title: "🎨 Theme packs are editable",
        description:
          "The new theme pack editor lets you tune UI colors directly in Synara, with shared theme tokens keeping the sidebar, composer, transcript, and controls in sync.",
      },
      {
        id: "sidebar-notifications",
        title: "🔔 Sidebar notifications are easier to read",
        description:
          "Thread activity now surfaces more clearly in the sidebar, so updates, background work, and attention states are easier to spot without opening every conversation.",
      },
      {
        id: "steadier-transcript-performance",
        title: "🧵 Steadier transcripts under load",
        description:
          "Transcript rendering and sidebar-owned state were separated more cleanly, reducing unnecessary churn while long conversations and live agent output are moving.",
      },
      {
        id: "runtime-mode-recovery",
        title: "🛡️ Safer runtime-mode recovery",
        description:
          "Codex runtime permissions now propagate more reliably across resumed sessions and provider restarts, keeping the app closer to the mode you actually selected.",
      },
      {
        id: "composer-and-picker-polish",
        title: "✨ Cleaner composer and picker styling",
        description:
          "Composer chrome, picker hover states, runtime controls, and changed-file rows picked up a more consistent visual pass across light and dark themes.",
      },
    ],
  },
  {
    version: "0.0.33",
    date: "Apr 20",
    features: [
      {
        id: "local-folder-browsing-in-composer",
        title: "📂 Browse local folders right from the composer",
        description:
          "Folder mentions now open a real local directory picker, so you can drill into nearby files and attach the right path without leaving the chat flow.",
      },
      {
        id: "cleaner-file-and-folder-mentions",
        title: "🗂️ Cleaner file and folder mentions",
        description:
          "Mention chips, file trees, and changed-file rows now use a lighter shared icon system that keeps paths easier to scan across the app.",
      },
      {
        id: "desktop-browser-and-runtime-upgrades",
        title: "🌐 Stronger desktop browser runtime",
        description:
          "The desktop browser path picked up better IPC plumbing, screenshots, clipboard support, and more efficient state syncing for browser-driven tasks.",
      },
      {
        id: "safer-startup-and-provider-recovery",
        title: "🛟 Smoother startup and provider recovery",
        description:
          "Project hydration, desktop startup, auth visibility, and aborted-turn cleanup were tightened up so sessions recover more predictably after interruptions.",
      },
    ],
  },
  {
    version: "0.0.32",
    date: "Apr 19",
    features: [
      {
        id: "steering-conversation-label",
        title: "↪︎ Steering messages are clearly marked",
        description:
          "Messages sent with steering now keep a lightweight 'Steering conversation' label above the bubble, even after the app reconciles with the server.",
      },
      {
        id: "calmer-foreground-update-checks",
        title: "🚦 Less aggressive background return checks",
        description:
          "Desktop update checks now wait for a real background return instead of reacting to every tiny blur/focus bounce.",
      },
      {
        id: "update-check-timeout-recovery",
        title: "🛟 No more stuck checking state",
        description:
          "If the updater never answers, Synara now times out and recovers instead of hanging on a permanent Checking status.",
      },
    ],
  },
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
      {
        id: "assistant-selections-as-context",
        title: "📎 Reuse assistant replies as attachments",
        description:
          "Select parts of an assistant response and send them back as structured context in your next prompt.",
      },
      {
        id: "stronger-thread-continuity",
        title: "🧵 Better thread continuity",
        description:
          "The app now remembers your last open thread, carries pull request context into draft threads, and keeps sidebar state more stable.",
      },
      {
        id: "stability-and-update-polish",
        title: "🩹 Smoother recovery and update checks",
        description:
          "Project creation recovery, foreground update checks, and a few rough edges around long messages and download state have been tightened up.",
      },
    ],
  },
  {
    version: "0.0.30",
    date: "Apr 18",
    features: [
      {
        id: "chats-are-now-available",
        title: "💬 Chats are now available!",
        description: "Write without a selected project, or create threads from there.",
      },
      {
        id: "new-shortcuts",
        title: "⌨️ New shortcuts",
        description:
          "Quickly open a new chat or jump to your latest project thread with dedicated shortcuts.",
      },
      {
        id: "claude-1m-context",
        title: "🧠 Claude 1M context support",
        description:
          "Take full advantage of Claude's 1M-token context window for long conversations and large codebases.",
      },
      {
        id: "bulk-thread-actions",
        title: "📁 Bulk thread actions",
        description: "Select multiple threads at once and act on them together.",
      },
      {
        id: "cleaner-reasoning-picker",
        title: "✨ Cleaner reasoning picker order",
        description:
          "The reasoning picker has been reordered to make the most common choices quicker to reach.",
      },
      {
        id: "polished-ui-ux",
        title: "💻 New polished UI/UX",
        description: "A round of visual and interaction polish across the app.",
      },
    ],
  },
  {
    version: "0.0.29",
    date: "Apr 18",
    features: [
      {
        id: "whats-new-dialog",
        title: "🆕 What's new, inline",
        description:
          "Every update now opens a one-time dialog highlighting the latest changes, so you don't have to hunt through a changelog to know what shipped.",
        details:
          "The dialog only shows up once per release — dismiss it and it stays out of your way until the next version.",
      },
      {
        id: "release-history-settings",
        title: "📚 Release history in Settings",
        description:
          "A full changelog lives under Settings → Release history, grouped by version in a collapsible accordion.",
        details:
          "Revisit any past release at any time. The same notes as the post-update dialog, nothing to hunt for.",
      },
    ],
  },
];
