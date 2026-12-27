export interface ChangelogFeature {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly image?: string;
  readonly imageAlt?: string;
  readonly details?: string;
}

export interface ChangelogEntry {
  readonly version: string;
  readonly date: string;
  readonly features: readonly ChangelogFeature[];
  readonly heroImage?: string;
  readonly heroImageAlt?: string;
}

const archive = {
  "2.7.1": {
    date: "Dec 27",
    features: [
      {
        id: "search-the-web-with-exa",
        title: "Search the web with Exa",
        description:
          "Ask your agent to look up a public API change or find recent documentation. Web search is off by default. Choose Turn on within 45 seconds of the first request to continue in the same turn. Synara sends nothing to Exa before you agree.",
      },
      {
        id: "choose-how-to-connect",
        title: "Choose how to connect",
        description:
          "Open Settings → Connectors → Web search with Exa. Free access works without an account and uses Exa’s rate limits. Choose Change access to sign in or use an API key. Start a new chat to give your agent access to additional Exa tools, including page fetching.",
      },
      {
        id: "keep-a-search-private",
        title: "Keep a search private",
        description:
          "Dismiss the prompt or turn search off and Synara remembers your choice. Exa may use searches to train its models. Synara blocks queries that contain recognizable secrets, contact details, financial identifiers, personal file paths or code blocks. Keep confidential information out of queries even with this filter.",
      },
      {
        id: "less-memory-during-heavy-sessions",
        title: "Less memory during heavy sessions",
        description:
          "In four alternating runs per build on a 48 GB M5 Pro Mac with a scripted Codex session, median peak memory fell from 2,869 to 2,126 MB. Startup memory fell from 1,170 to 802 MB and idle wake-ups dropped 49%. Results depend on your projects and hardware.",
      },
      {
        id: "long-chats-release-memory-sooner",
        title: "Long chats release memory sooner",
        description:
          "Synara releases Claude messages after reading them and clears finished prompt attachments for Cursor, Grok, Devin, Droid, Oh My Pi and Antigravity. OpenCode and Pi retain less tool output after each turn.",
      },
      {
        id: "clean-up-after-closing-work",
        title: "Clean up after closing work",
        description:
          "Chats with plans can leave the in-memory cache like other chats. Deleting a chat releases associated browser and device state. The editor, canvas and composer also release unused markers, fonts and image previews.",
      },
      {
        id: "open-files-and-diffs-while-synara-is-busy",
        title: "Open files and diffs while Synara is busy",
        description:
          "Large reads can wait up to 30 seconds instead of three before asking you to retry. Usage sync now counts one chat at a time so the server can handle other requests between queries. The counting rules stay the same.",
      },
      {
        id: "keep-terminal-output-moving",
        title: "Keep terminal output moving",
        description:
          "A busy terminal could freeze when output paused again just as it resumed. Synara now tracks that transition correctly. Abandoned sign-in terminals close after 30 minutes of inactivity.",
      },
      {
        id: "quit-without-waiting-for-a-reconnect",
        title: "Quit without waiting for a reconnect",
        description:
          "A window reconnecting as you quit could delay shutdown by up to 18 seconds. Synara closes remaining connections, cancels model catalog downloads and lets pending cache writes finish before exit.",
      },
      {
        id: "open-github-links-across-projects",
        title: "Open GitHub links across projects",
        description:
          "Set Open pull requests and issues to In Synara. A link in chat now opens in the matching project even if you are working in another folder. The current project takes priority. If no project matches or GitHub CLI is signed out, the in-app browser opens.",
      },
      {
        id: "read-signed-git-history-correctly",
        title: "Read signed Git history correctly",
        description:
          "With log.showSignature enabled, signature verification text could take the place of a commit subject or interfere with a commit range or file rename lookup. Synara now reads these records separately from signature output.",
      },
      {
        id: "see-when-a-codex-run-stops",
        title: "See when a Codex run stops",
        description:
          "Stopping a run now records the end of the turn even when Codex acknowledges the interruption before sending its final event. The chat can show that the run ended instead of leaving it unfinished.",
      },
      {
        id: "keep-a-swarm-proposal-from-blocking-chat",
        title: "Keep a swarm proposal from blocking chat",
        description:
          "Swarm plans accept empty optional model settings. Synara checks that a proposal can be reopened before saving it and tells the agent when a target is missing its model, so it can correct the plan.",
      },
      {
        id: "restore-desktop-menu-labels",
        title: "Restore desktop menu labels",
        description:
          "Native menu items including About, Close Window, Hide and Quit have their labels back. Translation checks now catch missing keys selected from lookup tables as well as keys used directly.",
      },
      {
        id: "compare-token-usage-on-public-profiles",
        title: "Compare token usage on public profiles",
        description:
          "See the estimated USD equivalent of lifetime tokens and individual top models at standard API input rates. The total includes models outside the top ten. Missing prices appear as dashes and incomplete totals are marked. This comparison excludes output pricing, caching and subscription terms and does not represent your bill.",
      },
      {
        id: "catch-up-after-switching-networks",
        title: "Catch up after switching networks",
        description:
          "With a compatible iPhone client, the desktop can overlap connection setup with authorization and send the latest event for each changed chat when up to 128 chats changed. Older clients keep their existing connection path. Access still requires a fresh account check.",
      },
      {
        id: "send-messages-and-follow-streaming-replies",
        title: "Send messages and follow streaming replies",
        description:
          "The desktop reads checkpoint information concurrently when sending and limits how much streaming data is in flight. If a slow client falls too far behind, it reloads current state instead of leaving an ever-growing queue on the host.",
      },
      {
        id: "recover-a-stalled-remote-tunnel",
        title: "Recover a stalled remote tunnel",
        description:
          "The host reports whether its connector is ready, so a saved route alone no longer signals that the desktop is reachable. After 16 consecutive failed probes with no active sessions, the host can restart a stalled connector.",
      },
      {
        id: "diagnose-pairing-and-reconnection-failures",
        title: "Diagnose pairing and reconnection failures",
        description:
          "Aggregate service reports distinguish rate limits, subscription checks, billing outages and partial access grants. Recovery measurements group successful remote reconnects after a tunnel error into time ranges to help identify persistent delays.",
      },
      {
        id: "find-the-right-provider-and-command",
        title: "Find the right provider and command",
        description:
          "The provider list includes Oh My Pi. The slash command guide shows /fork to branch a conversation and removes the unsupported /branch alias. The Stable guides also cover recent changes through 2.7.",
      },
    ],
  },
  "2.7.0": {
    date: "Dec 23",
    features: [
      {
        id: "plan-a-swarm-from-one-chat-beta",
        title: "Plan a swarm from one chat (Beta)",
        description:
          "Type /swarm followed by an objective in a project chat. Try asking one team to update independent API routes and another to write tests. Choose providers you already use, review the proposed teams and select Approve to start. Each worker uses your connected account’s allowance.",
      },
      {
        id: "test-a-few-tasks-before-starting-the-rest",
        title: "Test a few tasks before starting the rest",
        description:
          "A plan can contain up to 100 tasks. For more than five tasks, three run first by default. A failed trial pauses the rest. Four workers run at once by default, with a ceiling of eight across swarms on the computer. The default usage cutoff stops new assignments to an account at 80%.",
      },
      {
        id: "review-the-workers-that-need-you",
        title: "Review the workers that need you",
        description:
          "Open the swarm card to see who is waiting for input. Review takes you to the relevant chat. Stop interrupts active workers and cancels queued tasks while keeping finished work. Once the tasks settle, the original chat resumes with a summary.",
      },
      {
        id: "choose-where-workers-make-changes",
        title: "Choose where workers make changes",
        description:
          "In Git projects, each worker gets a worktree based on the chat’s checkout. If the repository has a remote, Synara pushes each worker branch when it names it. Outside Git, workers share the project folder. Pick independent tasks to avoid overlapping edits.",
      },
      {
        id: "use-synara-in-17-languages",
        title: "Use Synara in 17 languages",
        description:
          "Open Settings → General → Interface language to switch immediately, including native menus. System follows your device. Choose English, Italian, Spanish, Latin American Spanish, French, German, Brazilian Portuguese, Polish, Russian, Ukrainian, Turkish, Swedish, Japanese, Korean, Simplified Chinese, Traditional Chinese or Thai. Missing translations fall back to English.",
      },
      {
        id: "find-a-pdf-without-remembering-the-chat",
        title: "Find a PDF without remembering the chat",
        description:
          "Open Synara Design and filter by Artifacts, Images or PDFs. The library collects the latest artifact revisions and attachments from active chats. These files are available without Alto. Opening designs still requires Alto.",
      },
      {
        id: "bring-priority-chats-into-infinity",
        title: "Bring Priority chats into Infinity",
        description:
          "While Infinity is open, a running chat, a request for input or an unread result can appear on the active desktop without taking focus. Chats already on another desktop stay there. Close a pane to set it aside until the chat runs again or returns to Priority.",
      },
      {
        id: "read-status-at-a-glance",
        title: "Read status at a glance",
        description:
          "Blue borders show work in progress, indigo marks questions, amber marks approvals and green means a finished reply is unread. Desktop indicators help you find activity outside the current view.",
      },
      {
        id: "move-a-group-or-keep-one-column",
        title: "Move a group or keep one column",
        description:
          "Choose Tidy up → Stacked to put new chats below the previous ones. Shift-click panes or Shift-drag to select several, then drag a header to move them together. Undo reverses the whole move.",
      },
      {
        id: "introduce-two-chats",
        title: "Introduce two chats",
        description:
          "Choose Connect to… in a pane menu and pick a chat. Synara drafts a mention for you to edit and send. When connecting a local checkout with a worktree, start from the local chat.",
      },
      {
        id: "fold-away-long-environment-lists",
        title: "Fold away long Environment lists",
        description:
          "Collapse Threads and Pull requests independently. Both headings keep their counts visible, and the Threads heading shows status dots even when the list is closed.",
      },
      {
        id: "see-which-models-account-for-your-usage",
        title: "See which models account for your usage",
        description:
          "Public profiles list up to ten models with token share, turns and tokens. The ring counts all models used. Public pages also have canonical links and a dedicated sitemap so search engines can discover them.",
      },
      {
        id: "keep-reading-while-replies-arrive",
        title: "Keep reading while replies arrive",
        description:
          "Scrolling through long conversations is smoother while a reply streams. Images loading into the transcript cause fewer jumps, and the scrollbar and edge fades take less work to draw.",
      },
      {
        id: "navigate-a-busy-canvas",
        title: "Navigate a busy canvas",
        description:
          "Infinity reduces redraws during pans, zooms and drags. You can drag a live pane by its header again, double-click its title to rename it and see the minimap update when panes change width.",
      },
      {
        id: "keep-queued-messages-and-images-with-the-right-chat",
        title: "Keep queued messages and images with the right chat",
        description:
          "Queued messages wait for an active send to start its turn instead of disappearing unsent. Switching threads now gives the composer a separate image queue.",
      },
      {
        id: "recover-a-claude-conversation",
        title: "Recover a Claude conversation",
        description:
          "If Claude refuses full access, switch to Ask for approval and resend in the same thread. An expired login now points you back to sign-in. On Windows, Synara also checks the native Claude installation in your profile’s .local/bin when the desktop search path is stale.",
      },
      {
        id: "retry-antigravity-sign-in",
        title: "Retry Antigravity sign-in",
        description:
          "When the CLI is installed but signed out, retry from Accounts or the account editor. Antigravity and Oh My Pi logos stay visible in the picker, and the macOS notch shows the Antigravity icon and refreshes newly loaded icons.",
      },
      {
        id: "open-more-ssh-configurations-and-codex-histories",
        title: "Open more SSH configurations and Codex histories",
        description:
          "SSH now follows quoted Include paths containing spaces. Codex imports recognize conversation IDs even when the rollout filename uses different capitalization, including when tracing fork history.",
      },
      {
        id: "retry-after-a-failed-operation",
        title: "Retry after a failed operation",
        description:
          "Computer control can be enabled again after a failed settings write. A late update check error no longer hides Install when an update has already downloaded.",
      },
    ],
  },
  "2.6.0": {
    date: "Dec 21",
    features: [
      {
        id: "put-your-chats-on-one-canvas",
        title: "Put your chats on one canvas",
        description:
          "Open Infinity from the navigation rail, or choose Open in Infinity from a chat menu. Put a plan, an implementation and a review side by side. Each pane opens the original conversation, so you can keep working from either view.",
      },
      {
        id: "give-each-project-its-own-desktop",
        title: "Give each project its own desktop",
        description:
          "Add a desktop from the top bar and name it for a project or task. Dots show where agents are working or waiting for you. Layouts stay on this device. Closing a pane or deleting a desktop leaves the chats intact.",
      },
      {
        id: "find-the-next-chat-that-needs-you",
        title: "Find the next chat that needs you",
        description:
          "Click a marker at the edge of the canvas to jump to a waiting chat. Press Command+Option+A on Mac or Ctrl+Alt+A elsewhere to visit the next one, starting on this desktop. Press / on the canvas to search across desktops.",
      },
      {
        id: "reply-without-leaving-the-overview",
        title: "Reply without leaving the overview",
        description:
          "The floating dock names the chat that will receive your message. Send a reply there to bring that pane into view, or press Enter on the canvas to use its full composer. On an empty desktop, your first message starts a chat.",
      },
      {
        id: "follow-work-an-agent-delegates",
        title: "Follow work an agent delegates",
        description:
          "When an agent opens a child thread, it appears beneath its parent with a line connecting the two. The parent shows how many children are still working.",
      },
      {
        id: "keep-the-inspector-open-as-you-switch-chats",
        title: "Keep the inspector open as you switch chats",
        description:
          "Open a diff, file, terminal or browser beside the canvas. The inspector follows your selection and stays at normal size while you zoom. Each desktop remembers whether you left it open.",
      },
      {
        id: "move-between-the-big-picture-and-one-reply",
        title: "Move between the big picture and one reply",
        description:
          "Pinch or hold Command or Ctrl while scrolling to zoom from 10% to 200%. Shift+1 fits the whole desktop, Shift+2 fits the selected pane and Shift+0 restores actual size. Drag the minimap to travel across a large layout.",
      },
      {
        id: "read-a-conversation-in-place",
        title: "Read a conversation in place",
        description:
          "Scroll over a live pane to read it. Below 60% zoom, only the selected chat scrolls. Infinity restores your place when you return to a desktop, even if earlier messages arrive later. Scroll yourself to take control.",
      },
      {
        id: "focus-on-one-pane-at-a-time",
        title: "Focus on one pane at a time",
        description:
          "Press L for Centered mode and swipe sideways with two fingers to move between panes. Press F for full screen and Escape to return to the same view. On macOS, three-finger desktop switching depends on your trackpad settings.",
      },
      {
        id: "arrange-panes-and-undo-layout-changes",
        title: "Arrange panes and undo layout changes",
        description:
          "Drag a header to move a pane. Drag its right edge to resize all panes, or double-click the handle to reset their width. Tidy up groups panes by status or recent activity. Undo and redo apply to layout changes in the current session.",
      },
      {
        id: "keep-larger-desktops-responsive",
        title: "Keep larger desktops responsive",
        description:
          "Infinity displays up to four live chats at once. The selected pane loads first, followed by nearby chats. Other panes show previews. Zoom out further to see titles and simplified outlines.",
      },
      {
        id: "take-the-three-step-infinity-tour",
        title: "Take the three-step Infinity tour",
        description:
          "When Meet Synara Infinity appears after an update, choose Show me how. The tour highlights the rail button and ends with Open Infinity. New installations and phone-width windows skip the announcement. You can still open Infinity directly from the rail.",
      },
      {
        id: "choose-claude-opus-and-sonnet-5.6",
        title: "Choose Claude Opus and Sonnet 5.6",
        description:
          "New Claude chats default to the floating Opus alias, which follows the version your account reports. Opus 5.6 and Sonnet 5.6 are available in the picker with medium effort by default. You can still select 5.5 explicitly.",
      },
      {
        id: "refresh-every-enabled-claude-account",
        title: "Refresh every enabled Claude account",
        description:
          "Open Settings → Claude → Refresh models to check all enabled accounts without signing out. Synara can list new models between app updates. Auto permission mode still requires Claude Code to report the model for your account.",
      },
      {
        id: "keep-the-last-valid-model-list-offline",
        title: "Keep the last valid model list offline",
        description:
          "Synara checks its Claude catalog at startup and every six hours. If the download fails, it keeps the last valid copy. Catalog updates can add names and IDs, while existing models, aliases and defaults stay under app control.",
      },
      {
        id: "recognize-mates-across-devices",
        title: "Recognize Mates across devices",
        description:
          "The Mates button now uses the same outline as the iOS app. The navigation rail still highlights it when selected.",
      },
    ],
  },
  "2.5.0": {
    date: "Dec 21",
    features: [
      {
        id: "free-up-memory-as-you-switch-chats",
        title: "Free up memory as you switch chats",
        description:
          "Synara can release inactive transcripts even when a notification or a composer shortcut still needs to work. Nearby chats stay warm for ten seconds after a sidebar preview. Open chats and running work keep their own protections.",
      },
      {
        id: "close-a-diff-and-free-its-resources",
        title: "Close a diff and free its resources",
        description:
          "Closing a review pane can now stop its background diff workers. When the app goes idle, it also trims cached previews and accounts for more of the data held by each conversation.",
      },
      {
        id: "get-to-the-workspace-sooner",
        title: "Get to the workspace sooner",
        description:
          "Mini Chat, workspace search and several other panels load when you need them. Desktop also waits until first use to load browser vault tools, and the server defers its first usage snapshot.",
      },
      {
        id: "do-less-work-as-replies-stream-in",
        title: "Do less work as replies stream in",
        description:
          "Synara avoids copying the same conversation data as it moves from the server to the chat. The renderer also does less bookkeeping on each batch of text and each scroll.",
      },
      {
        id: "keep-large-histories-from-filling-up-memory",
        title: "Keep large histories from filling up memory",
        description:
          "The server uses smaller SQLite caches and lets the operating system manage database pages. It also trims idle memory and limits how much usage and terminal data it keeps ready for reuse.",
      },
      {
        id: "cut-background-activity",
        title: "Cut background activity",
        description:
          "Visible timestamps share a clock, hidden views skip unnecessary updates and desktop helpers wake less often. Synara also reclaims memory after the app moves into the background.",
      },
      {
        id: "limit-memory-spikes-during-browser-work",
        title: "Limit memory spikes during browser work",
        description:
          "Desktop bounds the data it keeps from browser automation and screenshot capture. Restoring browser sessions and opening protected storage no longer require large fixed buffers for small files.",
      },
      {
        id: "see-the-first-three-edited-files",
        title: "See the first three edited files",
        description:
          "The card below a reply keeps the first three files visible alongside the total lines added and removed. Expand the list to reveal the rest, or View changes to open the full diff.",
      },
      {
        id: "find-a-file-by-name",
        title: "Find a file by name",
        description:
          "File names stand out from their folders. Hover over a row or focus it with the keyboard to open the file in your editor or copy its path. Undo stays in the card header.",
      },
      {
        id: "recover-queued-messages-after-an-interruption",
        title: "Recover queued messages after an interruption",
        description:
          "Synara records when a queued message becomes active together with its start receipt. It can recover older receipts and retry work that was waiting on a failed checkpoint restore.",
      },
      {
        id: "reconnect-after-the-server-restarts",
        title: "Reconnect after the server restarts",
        description:
          "A replacement server can send a fresh snapshot even if its sequence number is lower. Late replies from an earlier replay can no longer move the chat back to a discarded position.",
      },
      {
        id: "stop-the-right-codex-turn",
        title: "Stop the right Codex turn",
        description:
          "When two starts overlap, Stop stays attached to the active Codex turn. Continuing a native Codex review also carries forward the previous turn ID.",
      },
      {
        id: "keep-desktop-actions-in-order",
        title: "Keep desktop actions in order",
        description:
          "Cancelling a waiting action leaves earlier work on the same target in place. Synara waits for cleanup during shutdown and stops starting queued turns as shutdown begins.",
      },
      {
        id: "keep-update-checks-from-getting-stuck",
        title: "Keep update checks from getting stuck",
        description:
          "Overlapping checks share one timeout. An error from an earlier download can no longer cancel the timeout for a newer check.",
      },
      {
        id: "handle-different-date-and-language-settings",
        title: "Handle different date and language settings",
        description:
          "Synara compares timestamps with different levels of precision and falls back to default formatting when a locale is invalid. Profile lookups keep their ordering separately for each user.",
      },
      {
        id: "run-one-local-mcp-server-per-connector",
        title: "Run one local MCP server per connector",
        description:
          "When several agents use the same local stdio connector, Synara starts one process and keeps their logical sessions separate. This helps with tools that can only open one instance. Changing the launch configuration retires the old process.",
      },
      {
        id: "recover-from-a-failed-connector-launch",
        title: "Recover from a failed connector launch",
        description:
          "If a local MCP server fails to connect, an error while closing it can no longer bring down the backend through an unhandled rejection. Synara keeps track of unfinished cleanup so it can try again.",
      },
      {
        id: "approve-a-headless-machine-from-the-desktop-app",
        title: "Approve a headless machine from the desktop app",
        description:
          "Sign in to Synara and open Settings → Connections → Devices → SSH → Enter a code. Enter the short code printed by the CLI and choose Approve before pairing. The CLI now shows these steps instead of sending you to an API page.",
      },
      {
        id: "capture-stalls-near-the-two-second-threshold",
        title: "Capture stalls near the two-second threshold",
        description:
          "The server measures event-loop delays more precisely so a pause just over two seconds is less likely to go missing from diagnostics.",
      },
      {
        id: "check-connector-support-and-reconnect-errors",
        title: "Check connector support and reconnect errors",
        description:
          "The connector guide now lists Antigravity among supported providers. The transport reference distinguishes a protocol mismatch from a server replacement so client developers can choose the right recovery step.",
      },
    ],
  },
  "2.4.2": {
    date: "Dec 18",
    features: [
      {
        id: "see-where-your-disk-space-goes",
        title: "See where your disk space goes",
        description:
          "Open Settings → Storage, formerly Worktrees. Pick a project to see its checkouts, then open a worktree to find its largest folders and linked chats. Select Other files for databases, backups, agent accounts, attachments and logs. Sizes are estimates.",
      },
      {
        id: "clean-up-one-project-at-a-time",
        title: "Clean up one project at a time",
        description:
          "Zoom into a project before choosing Free up to limit cleanup to that view. Synara checks Git and chat ownership again before removing a checkout. Branches and conversations stay available. Copy any ignored files you need, such as a local .env, before confirming.",
      },
      {
        id: "switch-between-the-graph-and-a-list",
        title: "Switch between the graph and a list",
        description:
          "Select a status in the legend to highlight matching worktrees. Press Escape to step back out of a group, or choose List to scan rows instead. Narrow windows switch to the list automatically. Existing Worktrees links open Storage.",
      },
      {
        id: "bring-over-longer-codex-conversations",
        title: "Bring over longer Codex conversations",
        description:
          "Synara can now import chats that Codex stores in pages. It follows the conversation back through earlier forks and stages the history in a private import store so you can continue the conversation in Synara.",
      },
      {
        id: "import-up-to-four-chats-at-once",
        title: "Import up to four chats at once",
        description:
          "Large Codex and Claude Code imports can copy four conversations in parallel. Stop after current lets copies already in progress finish and leaves the rest in the queue unstarted. Use Retry failed to revisit only the items that need attention.",
      },
      {
        id: "keep-the-sidebar-responsive-during-busy-runs",
        title: "Keep the sidebar responsive during busy runs",
        description:
          "In large workspaces, Synara loads controls and Git status near the visible projects. It groups bursts of background updates while keeping the open chat and requests for your input on the immediate path.",
      },
      {
        id: "browse-large-activity-and-kanban-views",
        title: "Browse large Activity and Kanban views",
        description:
          "Synara spends less time rendering distant rows and columns and checking Git for offscreen projects. Keyboard navigation still follows the complete Activity list, and a card stays mounted while you drag it.",
      },
      {
        id: "spend-less-time-rebuilding-the-archive",
        title: "Spend less time rebuilding the archive",
        description:
          "Settings skips work for hidden panels. The archive now builds a shared index of related chats once per update, so changing one title no longer rebuilds that index for every archived conversation.",
      },
      {
        id: "look-up-run-scripts-when-you-need-them",
        title: "Look up run scripts when you need them",
        description:
          "Open a project’s Run menu or dialog to discover scripts for that checkout. Saved commands keep priority. If a nested package appears while you type, your command keeps its original working directory.",
      },
      {
        id: "ask-an-agent-to-explain-a-flow",
        title: "Ask an agent to explain a flow",
        description:
          "Synara now tells agents that chat and Markdown previews can display Mermaid diagrams. Try asking for a sequence diagram of a sign-in flow. If a diagram is invalid or too large, you can still read its source.",
      },
      {
        id: "keep-alto-access-tied-to-the-right-account",
        title: "Keep Alto access tied to the right account",
        description:
          "Switching plans in an open checkout requires the matching verified account. Complimentary Alto access expires separately for each eligible account and stays separate from paid subscription billing.",
      },
      {
        id: "create-a-mate-on-the-selected-computer",
        title: "Create a Mate on the selected computer",
        description:
          "The + button beside Mates now names the selected SSH computer on hover and opens the editor there, even for its first Mate. Choose This computer to create locally again. Mates are in Beta and require Synara Alto.",
      },
      {
        id: "get-a-reply-when-a-subagent-finishes-late",
        title: "Get a reply when a subagent finishes late",
        description:
          "If a subagent reports after the parent turn ends, the report can now start a follow-up response. Results that arrive while the agent is still working stay in the current turn.",
      },
      {
        id: "recover-fork-history-across-letter-case-differences",
        title: "Recover fork history across letter-case differences",
        description:
          "Codex imports can find an earlier conversation even when the identifier in its filename uses uppercase letters and the fork refers to it in lowercase.",
      },
      {
        id: "keep-the-last-successful-git-refresh",
        title: "Keep the last successful Git refresh",
        description:
          "When two status checks overlap and the newer one fails, Synara can still display the successful result. A late response cannot overwrite a newer successful check.",
      },
      {
        id: "open-workspace-paths-copied-from-windows",
        title: "Open workspace paths copied from Windows",
        description:
          "Synara handles backslashes as separators before resolving a relative workspace path. The same project boundary checks apply on macOS and Linux.",
      },
      {
        id: "reconnect-to-the-account-service",
        title: "Reconnect to the account service",
        description:
          "Installations using the built-in account address now contact the live service. An explicitly configured account address still takes precedence.",
      },
      {
        id: "clarify-auto-mode-requirements-and-release-checks",
        title: "Clarify Auto mode requirements and release checks",
        description:
          "The runtime guide now lists the existing Auto minimums of Codex 0.124.0 and Claude Code 2.1.111. Contributor docs explain the parallel CI checks, and browser tests wait for draft recovery before retrying a send during deletion.",
      },
    ],
  },
  "2.4.1": {
    date: "Dec 16",
    features: [
      {
        id: "follow-a-run-from-the-mac-notch",
        title: "Follow a run from the Mac notch",
        description:
          "With Synara Alto, hover over the Notch island and right-click a chat. Related tool calls now fold together. Expand a group to see what ran, how long it took and which files changed, with additions and deletions for each file. Finished turns follow your Fold finished turns setting.",
      },
      {
        id: "inspect-a-failed-command-without-leaving-your-app",
        title: "Inspect a failed command without leaving your app",
        description:
          "Click a command in the island to read its output and exit code. Select the error text to copy it, or open a file edit to compare the diff. Long results scroll separately. For output over 8,000 characters, the preview keeps the beginning and end. In the main chat, existing Codex conversations now show saved output, exit codes and inline diffs too. Partial diffs omit line counts.",
      },
      {
        id: "prepare-long-chats-for-the-next-message",
        title: "Prepare long chats for the next message",
        description:
          "Turn on Background compaction in Settings → Chats → Conversation to reduce pauses when context fills up. It is off by default because a summary can cost tokens even if you never use it.",
      },
      {
        id: "keep-typing-while-claude-prepares-a-summary",
        title: "Keep typing while Claude prepares a summary",
        description:
          "With auto-compact enabled, Claude Code compacts a copy between turns. Send a message before it finishes and the original session continues immediately. Synara uses the copy only after checking the summary, the smaller context and both transcripts. Codex 0.169.0 and later handle compaction natively and respect your existing account or profile setting.",
      },
      {
        id: "explore-large-mermaid-diagrams",
        title: "Explore large Mermaid diagrams",
        description:
          "Open a diagram full screen to trace a long path. Zoom from 50% to 300%, drag to pan and click the percentage to fit the diagram again. Press Escape to return to the conversation. Copy still gives you the Mermaid source.",
      },
      {
        id: "mark-chats-as-read-from-projects",
        title: "Mark chats as read from Projects",
        description:
          "Use the double check mark in the Projects header to clear unread chats across Spaces on this computer. Chats in hubs, snoozed chats and chats on other computers keep their status.",
      },
      {
        id: "run-project-setup-from-a-paired-iphone-or-ipad",
        title: "Run project setup from a paired iPhone or iPad",
        description:
          "A compatible paired client can ask the host to run the project’s saved setup action in a new worktree. Setup continues for up to ten minutes even if the phone disconnects. Reconnecting can retrieve the result without installing dependencies twice.",
      },
      {
        id: "give-the-composer-more-room",
        title: "Give the composer more room",
        description:
          "Once a chat starts, compact views such as pop-outs, Design, the editor and Mates tasks drop the Local and branch pickers. Permissions, the model and the context indicator stay within reach. New chats still let you choose where to work.",
      },
      {
        id: "find-matches-with-fewer-file-reads",
        title: "Find matches with fewer file reads",
        description:
          "Workspace content search stops scheduling reads once it has enough matches in order. It can cancel work when a search is abandoned and uses a faster path for plain ASCII while preserving Unicode matching.",
      },
      {
        id: "count-changes-in-large-untracked-files-with-less-memory",
        title: "Count changes in large untracked files with less memory",
        description:
          "Git status reads untracked files in small chunks instead of loading each file into memory. Binary files are still detected throughout the scan. Files over 512 MiB skip line counting.",
      },
      {
        id: "load-less-code-at-startup",
        title: "Load less code at startup",
        description:
          "The Notch island now uses Synara’s existing icon renderer. This removes a separate rendering library from the initial web bundle while keeping provider and tool icons consistent.",
      },
      {
        id: "release-old-conversations-when-switching-chats",
        title: "Release old conversations when switching chats",
        description:
          "The chat window can now release earlier transcripts held by old callbacks. Tool output and nested activity count toward the thread cache limit, including data that arrives late. Visible chats, active work and pending decisions stay protected.",
      },
      {
        id: "reduce-background-interference-with-claude-sign-in",
        title: "Reduce background interference with Claude sign-in",
        description:
          "Health and usage checks no longer run claude auth status, and the periodic credential check is gone. This reduces the risk of interrupting a login renewal. A request that receives an authentication error during a turn can still retry once.",
      },
      {
        id: "keep-git-status-current-after-a-refresh",
        title: "Keep Git status current after a refresh",
        description:
          "A slow status check can no longer replace a newer result after a refresh. Local checks also skip remote lookups when the view does not need them.",
      },
      {
        id: "keep-diagrams-steady-as-they-load",
        title: "Keep diagrams steady as they load",
        description:
          "A placeholder holds the diagram’s place while it renders, avoiding a flash of source code. If rendering fails, the original code remains readable.",
      },
      {
        id: "read-the-speed-menu-over-a-translucent-picker",
        title: "Read the speed menu over a translucent picker",
        description:
          "Standard, Fast and Ultrafast now have a more opaque background in translucent windows so model names underneath no longer show through.",
      },
      {
        id: "keep-attachments-inside-their-folder",
        title: "Keep attachments inside their folder",
        description:
          "Synara rejects relative paths that climb above the attachments directory, including paths that mix forward slashes and backslashes.",
      },
    ],
  },
  "2.4.0": {
    date: "Dec 15",
    features: [
      {
        id: "start-a-chat-from-any-mac-app",
        title: "Start a chat from any Mac app",
        description:
          "Press Shift–Command–Space while Synara is running. Quick chat opens over your current app with your last project selected. Choose the project, model and access level, attach a file or screenshot, then press Enter. Quick chat is in Beta and free on macOS.",
      },
      {
        id: "keep-the-conversation-beside-your-work",
        title: "Keep the conversation beside your work",
        description:
          "Sending the first message expands the composer into an always-on-top mini chat. Watch the reply stream across Spaces, follow up there or open the same thread in the main window from its title bar. You can also right-click an existing chat and choose Pop Out in New Window. Mini chat is free on macOS.",
      },
      {
        id: "see-which-agents-need-you-at-the-top-of-your-mac",
        title: "See which agents need you at the top of your Mac",
        description:
          "With Synara Alto, hover over the Notch island to see requests for approval or input, work in progress and replies ready for review. On a display without a notch, look for a small pill at the top center.",
      },
      {
        id: "reply-from-the-notch-island",
        title: "Reply from the Notch island",
        description:
          "Right-click or Control-click a chat in the list to dock it. Read recent messages, respond to a pending approval, send a reply or stop the running turn. Choose Pop out to continue in a floating mini chat.",
      },
      {
        id: "make-the-mac-shortcuts-and-notifications-yours",
        title: "Make the Mac shortcuts and notifications yours",
        description:
          "Change or remove Quick chat in Settings → Keyboard shortcuts. If you use Shift–Command–Space for editor hints, choose another shortcut. Alto users can switch off the island under Settings → Notifications. Existing Mac installations get a one-time introduction with an option to open a mini chat.",
      },
      {
        id: "put-a-prompt-aside-without-losing-it",
        title: "Put a prompt aside without losing it",
        description:
          "Press Escape or use the shortcut again before sending. Your text is there when you reopen Quick chat. If the main window is closed, the shortcut brings Synara forward first.",
      },
      {
        id: "read-mermaid-diagrams-in-replies-and-markdown-files",
        title: "Read Mermaid diagrams in replies and Markdown files",
        description:
          "Ask an agent to draw a flowchart in a Mermaid code block, or preview a README that contains one. The diagram appears once the block settles. Copy gives you the editable source, and finding text in the thread reveals that source so you can search it.",
      },
      {
        id: "keep-reading-when-a-diagram-cannot-render",
        title: "Keep reading when a diagram cannot render",
        description:
          "Synara shows the code while a reply streams and falls back to it for invalid diagrams, blocks over 50,000 characters and flowcharts with image nodes. Diagrams load as you scroll near them and follow the current theme.",
      },
      {
        id: "comment-on-several-parts-of-an-artifact-at-once",
        title: "Comment on several parts of an Artifact at once",
        description:
          "Select a heading, a chart and its legend, then describe the change once in the composer below the preview. Click a selection again or remove its chip to leave it out. Press Enter or use the arrow to submit the set together.",
      },
      {
        id: "send-an-external-mcp-follow-up-to-an-existing-chat",
        title: "Send an External MCP follow-up to an existing chat",
        description:
          "Enable Send follow-up messages in Advanced permissions when creating an integration. The new synara_send_message tool starts a turn in an idle thread or queues the message behind an active turn. Existing integrations keep their permissions.",
      },
      {
        id: "retry-an-integration-message-without-posting-twice",
        title: "Retry an integration message without posting twice",
        description:
          "Reuse the same requestId for the same integration, thread and message. Match the returned messageId in synara_read_task to confirm delivery. Sending to a task the integration did not create also requires Read other project tasks.",
      },
      {
        id: "remember-the-starting-branch-for-each-project",
        title: "Remember the starting branch for each project",
        description:
          "Pick a branch in From once and later chats in that project reuse it. If you have never picked one or it disappears, Synara falls back to the branch checked out in the project folder.",
      },
      {
        id: "start-new-chat-worktrees-from-a-fresh-base",
        title: "Start new chat worktrees from a fresh base",
        description:
          "When your base is only behind its upstream, Synara can start from the newer remote commit without moving your local branch. If the fetch takes more than five seconds or fails, creation can continue with the last known state. Turn off Fetch before creating worktrees in Settings → Worktrees to always start locally.",
      },
      {
        id: "keep-local-commits-and-copied-changes-together",
        title: "Keep local commits and copied changes together",
        description:
          "A branch with unpublished or diverging work keeps its local starting point. Copying uncommitted changes also uses the local commit. The new fetch setting applies to chat worktrees. Automations, handoffs and agent-created threads keep their previous behavior.",
      },
      {
        id: "review-a-pull-request-beside-the-chat",
        title: "Review a pull request beside the chat",
        description:
          "The dock now matches Code review. Switch between Summary, Changes and Timeline, see added and removed line counts, check the source and target branches, and review checks, labels and conflicts. The title pencil, approval and merge actions are available in the same panel.",
      },
      {
        id: "switch-between-computers-in-mates",
        title: "Switch between computers in Mates",
        description:
          "When another computer shares Mates, choose a computer above the list. Each has its own SynMate, pinned Mates and Needs you section. An amber dot marks a computer waiting for you, and remote rows show the last activity time. Mates is in Beta with Alto.",
      },
      {
        id: "jump-to-the-right-mate-by-keyboard",
        title: "Jump to the right Mate by keyboard",
        description:
          "Command–1 through Command–9 follow the list on screen. The command palette still finds Mates across computers. When SynMate is working alone, the sidebar explains that instead of showing an empty team.",
      },
      {
        id: "transfer-less-data-while-agents-work",
        title: "Transfer less data while agents work",
        description:
          "Synara sends smaller changes to connected clients, compresses supported remote streams and avoids resending unchanged browser previews. A scripted workload measured 4.68 MB versus 15.99 MB, down 70.7% across WebSocket traffic and estimated desktop messaging. The simulated iOS cases were unchanged. Actual savings depend on the workload.",
      },
      {
        id: "resume-sidebar-updates-after-a-disconnect",
        title: "Resume sidebar updates after a disconnect",
        description:
          "On reconnect, Synara can pick up from the last update it received. If automatic recovery runs out of retries, Retry updates requests a fresh snapshot. An incomplete replay can no longer be mistaken for a successful refresh.",
      },
      {
        id: "continue-an-approved-oh-my-pi-plan-in-the-same-turn",
        title: "Continue an approved Oh My Pi plan in the same turn",
        description:
          "Choose Approve and execute on the active OMP plan to begin implementation and return the composer to Default. Refine plan, cancellation and answers to expired requests leave Plan mode in place. A trailing newline can no longer hide the approval question.",
      },
      {
        id: "inspect-files-while-planning-with-antigravity",
        title: "Inspect files while planning with Antigravity",
        description:
          "In Plan mode, Antigravity can ask once for a file read, search or supported inspection command. Writes and general execution stay blocked. Synara uses native Plan when available and handles the decision to leave it in the active turn. Initial file reads retain the title required by the provider.",
      },
      {
        id: "finish-tracking-opencode-background-commands",
        title: "Finish tracking OpenCode background commands",
        description:
          "A command can finish before its row appears or while the event stream is disconnected. Synara keeps early exit events and checks the OpenCode V2 shell record on reconnect so completed work can clear and the idle runtime can shut down.",
      },
      {
        id: "capture-the-browser-at-the-requested-size",
        title: "Capture the browser at the requested size",
        description:
          "Restored page zoom could change the size of screenshots after resizing a tab. Captures now use the display scale and retry once if the first image is empty or rejected. The panel restores its own zoom afterward.",
      },
      {
        id: "keep-other-people-s-commits-out-of-your-diff",
        title: "Keep other people’s commits out of your diff",
        description:
          "When your local base is only behind its upstream, branch comparisons, ahead counts and generated pull request descriptions use the upstream baseline so you can see what your branch actually changed.",
      },
      {
        id: "keep-drafts-and-attachments-when-a-retry-fails",
        title: "Keep drafts and attachments when a retry fails",
        description:
          "Closing a temporary chat can take time while its terminal shuts down. Cleanup now checks for a retry before discarding the draft. If deletion fails or the result is uncertain, your local text and attachments remain available.",
      },
      {
        id: "see-why-an-automation-stopped-after-a-restart",
        title: "See why an automation stopped after a restart",
        description:
          "When repeated failures disable an automation, Synara saves the failed run and its stop notice together. A late result, a read or an archive action can no longer overwrite the newer failure details.",
      },
      {
        id: "prevent-a-late-steer-from-starting-another-turn",
        title: "Prevent a late steer from starting another turn",
        description:
          "Clients can name the exact running turn they intend to steer. If it has ended or another turn has taken its place, the host rejects that message before saving it. Queued follow-ups and clients that omit the target keep their existing behavior.",
      },
      {
        id: "keep-old-previews-from-replacing-a-newer-capture",
        title: "Keep old previews from replacing a newer capture",
        description:
          "A browser preview that arrives after its tab closes, the panel hides or a newer capture takes over is discarded. Returning to the panel no longer brings back the outdated image.",
      },
      {
        id: "reduce-data-returned-by-the-account-api-database",
        title: "Reduce data returned by the Account API database",
        description:
          "Automatic Inbox sync no longer reads back an entire saved recap. Repeated host and account checks request fewer fields while retaining identity and access checks. This server change rolls out independently of desktop updates.",
      },
      {
        id: "keep-the-provider-guide-and-developer-checks-current",
        title: "Keep the provider guide and developer checks current",
        description:
          "The architecture guide now lists Oh My Pi among all ten providers. Shared helpers replace repeated workarounds, and the editor shortcut test waits for Monaco to load before checking which window handles the shortcut.",
      },
    ],
  },
  "2.3.0": {
    date: "Dec 14",
    features: [
      {
        id: "approve-a-pull-request-or-edit-its-title-in-code-review",
        title: "Approve a pull request or edit its title in Code review",
        description:
          "Read the diff, approve the change or continue your review on GitHub. To rename a pull request, select the pencil beside its title. Enter or clicking away saves the edit, Escape cancels it, and a rejected edit restores the previous title.",
      },
      {
        id: "mention-a-mate-by-name",
        title: "Mention a Mate by name",
        description:
          "Type @ in Chats or Mates and choose a Mate by name and role. Select the mention later to open the right conversation, even after a rename. A mention links to the chat without sending a message, assigning work or sharing the other conversation.",
      },
      {
        id: "open-saved-artifacts-from-mates-replies",
        title: "Open saved Artifacts from Mates replies",
        description:
          "A preview now appears where the Mate placed it in the answer. If the reply leaves out the preview, Synara adds a card when the turn finishes. Choose Open to return to the original thread with the Artifact selected.",
      },
      {
        id: "follow-background-commands-in-opencode",
        title: "Follow background commands in OpenCode",
        description:
          "When OpenCode hands a shell command off to the background and reports its process, you can follow it in the transcript and Environment panel. The indicator follows the reported process, so a wrapper that exits early can clear the indicator before the underlying build ends.",
      },
      {
        id: "report-a-bug-from-the-sidebar",
        title: "Report a bug from the sidebar",
        description:
          "On desktop or mobile, Report a bug opens a form with space for reproduction steps. If delivery fails, your draft stays available for another attempt. General feedback stays separate.",
      },
      {
        id: "know-what-goes-into-a-bug-report",
        title: "Know what goes into a bug report",
        description:
          "Synara 2.3.0 Stable sends the category and details you submit. It does not automatically attach an error log, your chat history or the contents of your project. Include the steps to reproduce the issue and leave out secrets.",
      },
      {
        id: "read-comparisons-and-copy-the-underlying-data",
        title: "Read comparisons and copy the underlying data",
        description:
          "Inline visuals can lead with the main figure and show before and after values together. Wide tables turn into cards in narrow chats. Expand opens a larger view, and Copy data gives you Markdown tables to paste into a report.",
      },
      {
        id: "check-merge-readiness-at-a-glance",
        title: "Check merge readiness at a glance",
        description:
          "Switch between Summary, Changes and Timeline while keeping the line counts visible on Changes. Expand checks and labels below the title, see conflicts when they exist and identify long branch names by their endings.",
      },
      {
        id: "see-which-model-a-subagent-used",
        title: "See which model a subagent used",
        description:
          "Each compact run row shows the agent, status and elapsed time alongside the provider, full model name and available reasoning effort. You can compare runs without opening each one.",
      },
      {
        id: "get-back-to-work-sooner-on-desktop",
        title: "Get back to work sooner on desktop",
        description:
          "The window can appear while the local server starts. Synara loads less-used panels and Mates assets on demand. On quit, the window can close while pending provider work finishes within a bounded wait.",
      },
      {
        id: "reconnect-to-several-computers-with-less-waiting",
        title: "Reconnect to several computers with less waiting",
        description:
          "Synara can request access to paired hosts together and reuse recent workspace state on reconnect. A missing host need not hold up the others. Long remote threads do less work before showing their latest messages.",
      },
      {
        id: "keep-the-first-words-of-a-reply-prompt",
        title: "Keep the first words of a reply prompt",
        description:
          "Across all ten built-in providers, Synara passes the first text fragment through immediately and groups small follow-up fragments for up to 40 milliseconds. It flushes pending text at tool and reasoning boundaries to preserve reading order.",
      },
      {
        id: "return-to-recent-work-with-less-reloading",
        title: "Return to recent work with less reloading",
        description:
          "Synara keeps a bounded set of recent threads, highlighted code and Artifact previews ready for reuse. Moving the pointer over a long transcript needs fewer layout checks, and offscreen videos wait until you scroll closer.",
      },
      {
        id: "choose-what-stays-on-the-rail",
        title: "Choose what stays on the rail",
        description:
          "Spaces, Kanban, pull requests, automations and Studio start in the overflow menu on the default rail. Use Customize to bring favorites back. Secondary text and icons take a subtle cool tint that adapts to the theme in light and dark modes.",
      },
      {
        id: "reduce-background-work-between-turns",
        title: "Reduce background work between turns",
        description:
          "Inbox reuses an identity check only within one sync pass and checks again if the token changes. Routine billing refreshes avoid rewriting unchanged accounts, and idle Mates need fewer database reads.",
      },
      {
        id: "stay-signed-in-across-desktop-restarts",
        title: "Stay signed in across desktop restarts",
        description:
          "Changing local ports no longer loses the desktop session. If an account check is slow or interrupted, retry from the rail or Connections settings. Expired or revoked sessions still require sign-in.",
      },
      {
        id: "keep-rewound-replies-out-of-the-conversation",
        title: "Keep rewound replies out of the conversation",
        description:
          "Late text and completion events for removed turns can no longer bring a reply back after a rewind, including during recovery after a restart. New turns can still reuse a provider item ID.",
      },
      {
        id: "keep-claude-accounts-connected-to-the-macos-keychain",
        title: "Keep Claude accounts connected to the macOS Keychain",
        description:
          "A custom Claude home path now keeps access to the login Keychain and uses a separate account entry. Existing sessions stay under the selected .claude folder. Global CLI preferences stored in .claude.json one level above it do not carry over automatically.",
      },
      {
        id: "use-the-full-space-below-panel-headers",
        title: "Use the full space below panel headers",
        description:
          "The Artifact preview fills the dock below its title instead of shifting to the right. Inbox, Mates, the editor and maximized panels leave room for sidebar navigation and history controls.",
      },
      {
        id: "read-long-code-lines-and-recreate-a-removed-mate",
        title: "Read long code lines and recreate a removed Mate",
        description:
          "Code blocks in Mates wrap by default so long commands stay inside the message. If you remove a Mate and the same proposal comes back, you get a fresh card you can act on.",
      },
      {
        id: "respect-approval-boundaries-in-delegated-work",
        title: "Respect approval boundaries in delegated work",
        description:
          "A Mate that requires approval cannot silently take full control of a thread with broader permissions. Delegated reports can also finish without holding up other work waiting to settle.",
      },
      {
        id: "keep-composer-suggestions-tied-to-the-right-reply",
        title: "Keep composer suggestions tied to the right reply",
        description:
          "When an agent posts a later update without a new request, the composer keeps the original response paired with your question when preparing suggestions.",
      },
      {
        id: "guard-local-writes-after-a-database-rollback",
        title: "Guard local writes after a database rollback",
        description:
          "If SQLite ends a transaction unexpectedly, Synara blocks subsequent writes in that transaction from being saved independently. The guard covers both Node and Bun.",
      },
      {
        id: "find-the-right-shortcut-for-closing-a-thread-tab",
        title: "Find the right shortcut for closing a thread tab",
        description:
          "The keyboard reference now documents Cmd+W on macOS and Ctrl+W on Windows and Linux when the terminal is neither focused nor open as a workspace. The shortcut itself is unchanged.",
      },
    ],
  },
  "2.2.0": {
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
  "2.1.0": {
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
  "1.1.0": {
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
  "1.0.9": {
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
  "1.0.8": {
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
  "1.0.6": {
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
  "1.0.6-beta.1": {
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
  "1.0.5": {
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
  "1.0.4": {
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
  "1.0.3": {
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
  "1.0.2": {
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
  "1.0.2-beta.1": {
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
  "0.9.1": {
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
  "0.9.0": {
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
  "0.8.4": {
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
  "0.8.3": {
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
  "0.8.2": {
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
  "0.8.1": {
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
  "0.8.0": {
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
  "0.7.3": {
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
  "0.7.2": {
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
  "0.7.1": {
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
  "0.6.7": {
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
  "0.6.6": {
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
  "0.6.5": {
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
  "0.6.4": {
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
  "0.6.3": {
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
  "0.6.2": {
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
  "0.6.1": {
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
  "0.6.0": {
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
  "0.5.5": {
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
  "0.5.4": {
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
  "0.5.3": {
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
  "0.5.2": {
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
  "0.5.0": {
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
  "0.4.2": {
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
  "0.4.1": {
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
  "0.4.0": {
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
  "0.3.9": {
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
  "0.3.8": {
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
  "0.3.7": {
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
  "0.3.5": {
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
  "0.3.4": {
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
  "0.3.3": {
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
  "0.3.2": {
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
  "0.3.0": {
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
  "0.2.41": {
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
  "0.2.4": {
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
  "0.2.3": {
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
  "0.2.2": {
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
  "0.2.1": {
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
  "0.2.0": {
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
  "0.1.8": {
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
  "0.1.6": {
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
  "0.1.5": {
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
  "0.1.3": {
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
  "0.1.2": {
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
  "0.0.50": {
    date: "May 28",
    features: [
      {
        id: "claude-opus-4-8",
        title: "Claude Opus 4.8 is available",
        description: "Synara now includes Claude Opus 4.8 in the Claude model picker.",
      },
    ],
  },
  "0.0.49": {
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
  "0.0.48": {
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
  "0.0.47": {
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
  "0.0.45": {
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
  "0.0.43": {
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
  "0.0.41": {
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
  "0.0.39": {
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
  "0.0.38": {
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
  "0.0.37": {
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
  "0.0.36": {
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
  "0.0.35": {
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
  "0.0.34": {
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
  "0.0.33": {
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
  "0.0.32": {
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
  "0.0.30": {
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
  "0.0.29": {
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
} satisfies Record<string, Omit<ChangelogEntry, "version">>;

export function archivedRelease(version: keyof typeof archive): ChangelogEntry {
  return { version, ...archive[version] };
}

const highlights = {
  "cursor-launch-fallbacks": {
    title: "Cursor launch fallback is much sturdier",
    description:
      "Synara now finds Cursor agent commands across more install layouts, including bundled sibling shims and legacy shim locations, while rejecting unsafe fallbacks.",
    details:
      "Cursor ACP command discovery now resolves safer CLI paths, honors bundled sibling launchers, preserves legacy shim coverage, and avoids falling back to paths that do not match the expected Cursor agent shape.",
  },
  "muxy-open-in": {
    title: "Muxy can open from Synara",
    description:
      "Open-in support now recognizes Muxy, so editor/open buttons can hand files to the right desktop target when Muxy is part of your workflow.",
    details:
      "Editor metadata, open-route handling, and focused coverage were extended so Muxy is treated as a supported external app alongside the existing editor launch targets.",
  },
  "live-message-trail": {
    title: "Live chats leave a clearer message trail",
    description:
      "Active replies now expose a calmer live trail through the transcript, making long-running turns easier to follow while new work arrives.",
    details:
      "The transcript gained MessageTrail rendering, shared message-trail logic, browser coverage, and timeline integration so live assistant activity can stay visible without fighting the normal message rows.",
  },
  "clipboard-image-sharing": {
    title: "Image sharing works better on desktop",
    description:
      "Share cards and exported profile visuals can now use the desktop clipboard image path, making it easier to paste polished snapshots elsewhere.",
    details:
      "The web share-card export path now cooperates with desktop clipboard IPC, including preload contracts and browser-side helpers for copying generated image blobs.",
  },
  "claude-credential-keepalive": {
    title: "Claude credentials stay fresh longer",
    description:
      "Synara refreshes Claude credential freshness on macOS so long sessions are less likely to hit the familiar stale-token sign-in failure.",
    details:
      "A Claude credential keepalive helper, adapter integration, and focused tests now keep the OAuth token file active enough to avoid the roughly eight-hour stale credential path.",
  },
  "tool-call-details": {
    title: "Tool calls are easier to inspect",
    description:
      "Transcript tool calls now expose clearer detail dialogs for shell commands, patches, file changes, and tool output, so review-heavy chats are easier to audit.",
    details:
      "Synara now formats tool command transcripts, normalizes patch/change output, labels more tool kinds consistently, preserves structured work metadata through the timeline, and adds focused coverage for tool-call labels and formatting.",
  },
  "transcript-flow": {
    title: "Long chats stay calmer while work is running",
    description:
      "Transcript grouping and scroll behavior were refined so live assistant text, collapsed work rows, sidechat panes, and tool-only activity behave more predictably.",
    details:
      "This release tightens message timeline derivation, keeps real assistant text separate from tool/work rows, improves collapsed-turn signatures, preserves assistant selection actions, and adds focused tests for timeline rows and ChatView state.",
  },
  "multi-pane-navigation": {
    title: "Multi-pane work is quicker to navigate",
    description:
      "Recent views, split chats, pinned threads, hover cards, and project sidebar actions received a round of smaller navigation polish.",
    details:
      "Recent view switching, sidebar hover-card anchors, thread/project hover content, pin toggles, chat header actions, project shortcut targets, and split/sidechat affordances now share more predictable state and keyboard routing.",
  },
  keybindings: {
    title: "Keyboard shortcuts got stricter",
    description:
      "Shortcut defaults and migrations are now safer, with better handling for chat creation, terminal actions, navigation, and stale keybinding rows.",
    details:
      "Server and web keybinding logic now validates persisted bindings more carefully, avoids carrying conflicting defaults forward, improves new-chat/new-terminal command resolution, and has expanded regression coverage.",
  },
  "automation-approval-safety": {
    title: "Automation setup asks for the right approval",
    description:
      "Automation creation and updates now separate setup prompts, update-only flows, approval fallbacks, and risk acknowledgement more carefully.",
    details:
      "This release hardens conversational automation setup, preserves update-only approval paths, restores the approval fallback, strips carried setup filler from prompts, and keeps the risk acknowledgement gate attached to dispatch.",
  },
  "desktop-update-hardening": {
    title: "Desktop updates and startup are quieter",
    description:
      "The desktop shell now suppresses noisy Node warnings in more places and hardens electron-updater command handling on Windows.",
    details:
      "Desktop startup applies safer warning handling, voice transcription edge cases were tightened, and electron updater command construction now has dedicated security coverage around Windows process spawning.",
  },
  "icons-and-ui-polish": {
    title: "The interface has more useful visual signals",
    description:
      "Provider icons, central icon assets, model pickers, composer controls, automation banners, Kanban cards, preview cards, and tooltips were cleaned up in small but visible ways.",
    details:
      "Synara now ships a curated central-icons set, improves provider/model picker presentation, refines composer picker and automation banners, adds better project/thread hover details, and keeps repeated UI surfaces closer to the same visual language.",
  },
  "transcript-turn-stability": {
    title: "Transcript turns collapse more reliably",
    description:
      "Long-running assistant work, collapsed turn rows, and transcript tail-follow behavior are steadier during active output and after reconnects.",
    details:
      "The timeline now falls back to the latest turn when visible turn ids are empty, fixes collapsed-turn and tail-jitter edge cases, and keeps scroll-follow logic scoped to real transcript messages instead of tool-only churn.",
  },
  "browser-and-copy-flow": {
    title: "Browser sessions and copy links feel smoother",
    description:
      "In-app browser sessions recover better, and copy-link flows now have cleaner behavior when moving between browser and chat contexts.",
    details:
      "Browser session handling, copy-link actions, local image preview state, and shared error-card behavior were tightened so browsing, previewing, and moving references into prompts produce fewer stale or duplicated states.",
  },
  "settings-and-density": {
    title: "Settings open faster and density is easier to tune",
    description:
      "Settings navigation, sidebar search, and UI density controls picked up polish so repeated configuration work feels lighter.",
    details:
      "Settings page open avoids extra streaming-tick re-renders, sidebar search deep links can jump directly to matching settings, UI density follow-ups refine sidebar and composer spacing, and shared project menus replace older bespoke editor picker code.",
  },
  "editor-and-kanban-polish": {
    title: "Editor and kanban workflows are cleaner",
    description:
      "Editor mode feedback, project picker reuse, kanban composer menus, and image preview handling all received focused follow-ups.",
    details:
      "This release fixes editor-mode production feedback, shares project menu picker behavior, splits kanban composer menu discovery from editor logic, and consolidates local image preview state across chat and editor views.",
  },
  "claude-fable-5": {
    title: "Claude Fable 5 available to Claude and Cursor",
    description:
      "Claude Fable 5 now appears across the Claude and Cursor model paths, so you can pick the new model without hand-editing provider settings.",
    details:
      "The shared model contract, Cursor variant list, keybinding metadata, provider discovery invalidation, and model-picker coverage were updated so Claude and Cursor stay in sync when new supported models land.",
  },
  "cursor-acp-discovery": {
    title: "Cursor model discovery is smarter",
    description:
      "Cursor-backed sessions now discover ACP model support more reliably, refresh stale model lists, and recover better when the provider reports partial or invalid state.",
    details:
      "Cursor ACP support now has stronger parsing, refresh, health, and adapter handling, with tests for discovery fallbacks, stale cache invalidation, and provider health behavior.",
  },
  "composer-picker-polish": {
    title: "Composer controls are easier to scan",
    description:
      "Model and options pickers are split more cleanly, empty threads keep the focused picker layout, and stacked composer panels have steadier sizing.",
    details:
      "The composer stack now uses shared panel content and sizing helpers, refreshed trait-picker behavior, tighter queued/live-change headers, and extra browser/unit coverage for compact controls and panel styles.",
  },
  "windows-titlebar-and-packaging": {
    title: "Desktop chrome and installers got sturdier",
    description:
      "Windows desktop builds now use a more reliable custom titlebar path, and Linux download metadata matches the current AppImage asset naming.",
    details:
      "The desktop app gained centralized Windows caption controls, top-bar gutter handling, preload IPC support, font-family cleanup, and backend Node option tests, while the marketing download page now points at the `-x64` AppImage naming used by current releases.",
  },
  "stream-recovery-and-memory": {
    title: "Long-running sessions recover under pressure",
    description:
      "Backend memory diagnostics, WebSocket backpressure handling, and live stream recovery were tightened so heavy sessions stay predictable.",
    details:
      "This release adds memory diagnostics, stream backpressure guards, buffered provider-runtime ingestion coverage, and Codex app-server recovery fixes to keep partial streams and reconnects from leaving the UI stale.",
  },
  "message-and-sidebar-fixes": {
    title: "Small UI fixes landed across chat and navigation",
    description:
      "Plugin mention icons stay correct after sending, sidebars and search palettes have sharper state, and chat/task rows picked up focused polish.",
    details:
      "Mention-chip icon logic, composer mention parsing, sidebar route metadata, search palette tests, active task cards, right-dock layout, root route chrome, and settings navigation all received focused fixes.",
  },
  "workspace-pinning-depth": {
    title: "Important work can stay pinned",
    description:
      "Projects, threads, and specific transcript messages can now be pinned so the context you keep returning to stays close at hand across sessions.",
    details:
      "Pin state is now projected through the orchestration model, stored in dedicated persistence columns, reconciled for older databases, and shared with focused client stores so sidebar ordering, project rows, and thread detail all agree after reloads.",
  },
  "environment-memory": {
    title: "Thread context has a memory shelf",
    description:
      "The environment panel now carries pinned messages and editable notes, giving long-running chats a durable place for decisions, constraints, and useful references.",
    details:
      "Pinned message actions round-trip through server commands and snapshots, while thread notes autosave through the same projected thread detail path. This keeps the side panel useful without turning the transcript itself into a scratchpad.",
  },
  "composer-mentions-drafts": {
    title: "Composer references behave better",
    description:
      "Mention chips, draft restoration, queued composer headers, picker sizing, and empty-chat controls were cleaned up so references stay readable while you build prompts.",
    details:
      "Mention parsing now has shared helpers and tests, composer drafts keep stronger thread/project references, and compact controls use consistent iconography across the empty state and active chat surface.",
  },
  "resumable-desktop-updates": {
    title: "Desktop updates can resume",
    description:
      "The desktop updater now has resumable download infrastructure with coverage for partial files, retries, checksum-style state, and release browser test fixes.",
    details:
      "The update downloader writes through a dedicated resumable path, validates persisted metadata, handles interrupted ranges, and is tested separately from the Electron main process wiring so future updater changes have a sturdier base.",
  },
  "git-action-guardrails": {
    title: "Git actions know when pull is available",
    description:
      "Git action controls now surface pull availability more accurately and avoid offering branch actions that cannot safely run for the current repository state.",
    details:
      "The Git core contract, broadcaster, React query helpers, and UI control logic now carry pull availability together, so action buttons line up with upstream/behind checks instead of guessing locally in the component.",
  },
  "claude-terminal-reliability": {
    title: "Runtime failures are easier to survive",
    description:
      "External Claude shutdowns, terminal cleanup, websocket RPC errors, and provider session recovery picked up extra guards for reconnects and interrupted work.",
    details:
      "Claude SIGTERM from outside Synara is treated as a benign suspend path, terminal process cleanup has stronger tests, and websocket RPC failure handling is less likely to leave the UI believing a request is still in flight.",
  },
  "migration-and-release-hardening": {
    title: "Migrations and release checks got sharper",
    description:
      "Pinned-state migrations, snapshot projection tests, browser release tests, shortcut tests, and shared pinning logic were expanded to keep this deeper state model predictable.",
    details:
      "New migrations cover pinned messages, thread notes, and project pins; legacy pinned-thread reconciliation was tightened; and the release suite now exercises the new state through contracts, server projection, shared helpers, and web UI logic.",
  },
  "opencode-provider-depth": {
    title: "OpenCode support is much deeper",
    description:
      "OpenCode startup, model discovery, command discovery, server connection options, and experimental WebSocket mode now flow through the same settings and runtime paths as the rest of Synara.",
  },
  "opencode-command-discovery-settings": {
    title: "Slash commands respect your OpenCode setup",
    description:
      "Composer slash-command discovery now uses the configured OpenCode binary, server URL, password state, and WebSocket mode, so command lists match the runtime you actually selected.",
  },
  "desktop-update-recovery": {
    title: "Desktop updates are harder to get stuck",
    description:
      "The updater now caches GitHub release metadata, preserves actionable update state across transient failures, detects stalled downloads, and clears stale same-version update payloads more deliberately.",
  },
  "chat-chrome-refresh": {
    title: "The chat surface feels tighter",
    description:
      "Composer padding, button spacing, picker sizing, panel headers, banners, dock surfaces, and chat chrome were tuned so the main workspace reads cleaner without losing controls.",
  },
  "desktop-window-polish": {
    title: "Desktop chrome fits the OS better",
    description:
      "macOS traffic-light spacing, sidebar seams, Electron card borders, motion, and titlebar controls were refined so the app frame feels more native on desktop.",
  },
  "markdown-and-transcript-performance": {
    title: "Large chats do less unnecessary work",
    description:
      "Markdown parsing is deferred more carefully, pending-interaction state is derived in one place, and transcript/session rendering avoids extra churn during busy or long-running chats.",
  },
  "settings-back-navigation": {
    title: "Settings back navigation lands in the right place",
    description:
      "The Settings sidebar back button now restores the last valid chat route, falls back to the newest live thread when needed, and drops stale split-view routes before navigating.",
  },
  "legacy-database-repairs": {
    title: "Imported legacy databases recover missing columns",
    description:
      "Fresh repair migrations reconcile older imported migration trackers that skipped Synara's sidechat-source or pinned-thread columns, preventing startup crashes in those upgraded histories.",
  },
  "opencode-visual-polish": {
    title: "OpenCode looks better in dark mode",
    description:
      "The OpenCode provider icon now switches to a clearer reversed asset in dark mode, with sidebar and provider picker styling adjusted around it.",
  },
  "settings-surface-cleanup": {
    title: "Settings are easier to scan",
    description:
      "Repeated boolean settings were consolidated into a shared row pattern, provider install rows got cleaner reset behavior, and OpenCode-specific controls sit with the rest of provider tools.",
  },
  "desktop-platform-polish": {
    title: "Desktop startup feels more native",
    description:
      "Windows now hydrates the desktop environment from the registry so provider CLIs are found reliably, macOS keeps Liquid Glass styling only where it belongs, and older Macs get a rounded dock icon without breaking Tahoe.",
  },
  "dock-state-recovery": {
    title: "Right dock and saved UI state are sturdier",
    description:
      "Recovered browser, dock, sidechat, split-view, and panel state is now validated before use, preventing stale or corrupted localStorage from crashing the workspace.",
  },
  "composer-picker-refresh": {
    title: "Composer pickers are cleaner",
    description:
      "The traits picker and shared menu styling were refreshed with a tighter layout, clearer selection states, and a calmer feel across model and composer controls.",
  },
  "provider-runtime-fixes": {
    title: "Provider runtime noise is reduced",
    description:
      "Claude thinking-token telemetry no longer floods the timeline, provider task warnings are deduplicated more carefully, and Codex home overlays avoid stale SQLite sidecar files during startup.",
  },
  "daily-polish": {
    title: "Small workflow details got sharper",
    description:
      "Context meter labels, edit actions, completion separators, Git controls, diff routing, desktop update retry state, and shortcut handling all picked up focused fixes for smoother day-to-day sessions.",
  },
  "attachment-previews-stay-visible": {
    title: "Image attachments stay visible after sending",
    description:
      "Persisted image previews now load through the same reliable byte-serving path as local generated images, fixing the brief preview flash followed by broken attachment thumbnails.",
  },
  "provider-ordering": {
    title: "Provider order is now yours to arrange",
    description:
      "The settings screen now lets you drag providers into the order that fits your workflow, and the composer, sidebar, search palette, and plugin surfaces follow the same custom ordering.",
  },
  "opencode-snapshot-cleanup": {
    title: "Cleaner OpenCode and Kilo transcript updates",
    description:
      "Synthetic snapshot progress is filtered more carefully, so restored or refreshed provider output avoids repeating internal progress text while keeping real assistant activity intact.",
  },
  "diff-header-totals": {
    title: "Diff totals are easier to trust at a glance",
    description:
      "The chat header now owns unified diff totals, keeping added and removed line counts consistent between the header and diff panel as content refreshes.",
  },
  "codex-generated-images": {
    title: "Codex image generation now renders in chat",
    description:
      "Generated images from Codex are captured as local artifacts, rendered inline in assistant messages, and include expand and download controls without dragging bulky base64 payloads through the transcript.",
  },
  "secure-local-image-route": {
    title: "Generated images use a safer local route",
    description:
      "Synara now serves generated files through a dedicated local-image endpoint with MIME checks, workspace-aware path resolution, and Codex generated_images allowlists for both the normal home and desktop overlay home.",
  },
  "provider-favorites": {
    title: "Provider favorites are quicker to manage",
    description:
      "The provider model picker gained native favorite toggles and cleaner context-menu separators, making large Codex, Cursor, and OpenCode model lists easier to shape around the models you actually use.",
  },
  "websocket-and-server-polish": {
    title: "Transport and server edges are steadier",
    description:
      "WebSocket HTTP URL helpers, lifecycle events, provider runtime ingestion, and chat-route plumbing were tightened so generated artifacts and cleanup events move through the app more predictably.",
  },
  "visible-browser-use-webview": {
    title: "Browser-use now drives the visible browser",
    description:
      "The desktop browser and browser-use tools now share the same visible webview, so automation, screenshots, navigation, and manual browsing stay in sync instead of racing separate hidden pages.",
  },
  "browser-panel-polish": {
    title: "The browser panel is steadier",
    description:
      "Browser resizing, overlay handling, tab controls, screenshot actions, and browser-use panel requests were tightened while keeping the browser from reopening by default.",
  },
  "plan-markdown-actions": {
    title: "Plans are easier to export",
    description:
      "Proposed plans now share one compact action set for copying markdown, saving into a `.plan` workspace folder, or exporting a markdown file through the desktop save dialog.",
  },
  "split-pane-maximize": {
    title: "Split panes expand predictably",
    description:
      "Expanding a chat pane now opens that selected chat as the single full-screen surface, closing the rest of the split layout.",
  },
  "git-branch-pr-flow": {
    title: "Git flows are smoother",
    description:
      "The Git menu now includes branch creation with Synara-style names, and PR creation can recover from GitHub duplicate-PR responses by reusing the existing open pull request.",
  },
  "runtime-idle-cleanup": {
    title: "Idle sessions clean up after themselves",
    description:
      "Provider runtimes and Codex discovery sessions now stop after idle periods, while active turns and pending approvals remain protected from premature shutdown.",
  },
  "assistant-stream-stability": {
    title: "Streaming output lands in the right message",
    description:
      "Assistant turn ingestion now prefers existing completed item IDs when possible, reducing placeholder duplication and keeping streamed assistant text attached to the intended message.",
  },
  "diff-copy-and-thread-details": {
    title: "Small workflow polish landed",
    description:
      "Diff views can copy the full patch directly, terminal-started chats get a clearer header icon, sidebar titles truncate more cleanly, and long transcripts cap normalized messages for lighter rendering.",
  },
  "assistant-selections-as-context": {
    title: "📎 Reuse assistant replies as attachments",
    description:
      "Select parts of an assistant response and send them back as structured context in your next prompt.",
  },
  "stronger-thread-continuity": {
    title: "🧵 Better thread continuity",
    description:
      "The app now remembers your last open thread, carries pull request context into draft threads, and keeps sidebar state more stable.",
  },
  "stability-and-update-polish": {
    title: "🩹 Smoother recovery and update checks",
    description:
      "Project creation recovery, foreground update checks, and a few rough edges around long messages and download state have been tightened up.",
  },
} satisfies Record<string, Omit<ChangelogFeature, "id">>;

export function archivedFeature(id: keyof typeof highlights): ChangelogFeature {
  return { id, ...highlights[id] };
}
