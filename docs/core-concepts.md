# Core concepts

Synara becomes much easier to use once its ownership model is clear: **each task owns one body of
work** — its conversation, provider session, working environment, tool activity, and Git changes.

## The hierarchy

| Concept          | Meaning                                                             |
| ---------------- | ------------------------------------------------------------------- |
| Workspace        | The complete Synara application and the projects available in it    |
| Project          | A folder on its execution computer, preferably a Git repository     |
| Task             | One durable unit of work inside a project                           |
| Goal             | An explicit persistent objective attached to one task               |
| Turn             | One user instruction followed by the provider's work and response   |
| Provider session | The coding-agent session attached to the task                       |
| Environment      | The local checkout or isolated Git worktree where the task operates |

A project can contain many tasks. Each task has its own transcript and provider lifecycle. Tasks
using separate worktrees also have separate working directories and branches.

New thread (⌘N on macOS, Ctrl+N elsewhere) reopens an unsent draft. Once a send is in progress,
including worktree preparation, it opens another draft while the original send continues.
The task appears in the sidebar before Git preparation finishes, with a **Preparing worktree**
indicator. Its provider session starts only after the worktree is ready. If preparation fails or
is cancelled, the task and its prompt remain available for retry. Pressing Send again while a
message for the same task is still being sent shows a notice and keeps the new text in the
composer; it is not sent twice.

Empty chats show an animated ASCII background by default. Turn it off in **Settings →
Appearance → ASCII background**. With reduced motion enabled, the field stays still; deliberate
clicks can still trigger a ripple. The composer keeps its own surface over the pattern. The
decoration pauses while its chat is hidden.

## The main surfaces

- **Sidebar** — projects, spaces, tasks, and activity requiring attention. The rail
  is a fixed column of icon tabs for Home, Spaces, Tasks, Code review, Canvas, Automations, Hubs, and
  Settings, with the thread panel beside it and the route shown as a card inset from the window.
  The Activity view (the bell, `mod+alt+u`) leads with **Priority**: every chat waiting on an
  answer, then unseen finished or failed work, then running chats, with no cap. Rows keep their
  place while you work through them, and read rows stay until **Clear read from Priority** in
  the Activity options or until the view reopens. Other chats follow under Today, Yesterday,
  and Earlier.
  Open saved threads appear as tabs across the top of the chat. Unsent drafts stay out of
  the tab strip until they become saved threads on the first send. Saved tabs remain
  available to return to while an unsent draft is on screen, including in the editor view.
  The command palette searches titles, project metadata, and settled user/assistant messages
  across saved chats, including chats not recently opened. Archived, deleted, and subagent
  chats stay out of message results. Every search word must match the message body;
  the server returns at most 50 hits with short excerpts. Message matching ignores ASCII letter case.
  Archiving the open thread or marking it **Done** opens the most recently used unfinished chat
  in the active Space, ordered by its last human message (or creation time). The **Chats** list
  and a Hub's own folder belong to no Space, so their chats count in every Space. A Hub thread in
  a linked repository follows that repository's Space. With **Void** selected, only projects not
  filed in any Space count. If none remains, New thread reopens an unsent draft.
  Actions on other threads keep the current chat open.
  Both Archive and Done offer an **Undo** toast; undoing an action on the open thread returns to it.
  Connected-computer rows expose **Pin**, **Archive**, and **Done/Undo** on hover or keyboard focus,
  including in Priority. The controls replace the remote badge while visible and always act on
  that chat’s owning computer; disconnected rows cannot make changes.
- **Code review** — pull requests and issues from the GitHub repositories of your projects, with a
  detail pane and three actions on every item (see [Code review](#code-review))
- **Tasks** — a to-do list for anything you need to do, with or without
  a project. Select a to-do to open its floating card, then hand it to an agent with **Start**: pick the
  provider, model, and effort, the project or folder it works in, and a new or existing chat. The
  agent receives the to-do's current title and note. The to-do then follows the chat's status — Running, Needs you, Review when the agent finishes, or
  Failed — and its details show the agent's recent activity, let you approve a pending request
  without opening the chat, and show the agent's latest reply for review before you mark it done. A
  List / Kanban switch in the header opens the Kanban board instead, and the Tasks entry remembers
  the view you picked. An agent can also keep the list from a chat: ask it to note something for
  later and it adds a to-do with `synara_create_todo`, filed under the chat's project unless the
  to-do is unrelated to it. `synara_list_todos` reads the list and `synara_update_todo` edits a
  to-do or marks it done. Adding a to-do starts no agent work; handing a to-do to a chat and
  deleting it stay in the Tasks view.
- **Kanban** — the Attention view groups chat cards into Draft, In Progress, Awaiting you,
  and Done; Classic keeps the three-column layout. Approval/input requests, failures, and
  stalled work surface in Awaiting you. Needs review requires a live-confirmed open PR in a
  dedicated worktree. Drafts can be sent as persistent goals. Kanban and Tasks reuse the
  same draft dispatcher, preserving provider-instance selection and edits made while sending.
  The `synara_*_kanban_*` gateway tools read and drive durable cards within the caller's
  ordinary project; local composer drafts remain client-only. Gateway draft creation uses
  the local checkout; isolated worktree callers can create a task instead. These tools do
  not change the Tasks to-do records; the `synara_*_todo` tools do.
- **Synara Infinity** (Beta label) — the rail's Infinity item shows chats as panes on a zoomable,
  pannable canvas, grouped into desktops you switch between like macOS Spaces. Panes snap to a grid
  of 451×772 cells; drag a pane by its header (or the move handle) to the nearest free cell. The
  handle in the gutter right of a pane (its grip shows on the selected pane) sets every pane's
  width, from 360 to 960 px, keeping that pane's left edge in place; a double click restores 451.
  In a short window, new panes and panes centered as the window shrinks fit above the dock
  at up to 100% zoom. Explicit magnification above 100% is preserved.
  Zoom is one uniform scale from 10% to 200%, like a design canvas: a pane keeps its 100% layout and
  only gets smaller or larger, and 100% is its real size at the Settings font size. Pinch or
  Cmd/Ctrl+scroll zooms about the pointer; −/+ and ⌘−/⌘+ step through 10, 25, 50, 75, 100, 150
  and 200% around the focused pane, and the zoom menu adds 100% (⇧0), Zoom to fit all (⇧1) and
  Zoom to pane (⇧2). At most four panes run a live chat. The selected chat loads first, even during a desktop
  slide. Nearby chats load one at a time after the slide. Other panes show a static copy of their
  chat (lines instead of text when far out), and below 60% a title chip
  names each pane. Infinity keeps up to four plain-text previews of 600 characters each per chat
  in memory for up to 200 chats. These previews stay out of the saved layout. Scrolling up and down over a live chat scrolls it, selected or not (below 60%
  only the selected one), and pans the canvas elsewhere; a clearly sideways scroll pans over a
  chat too, unless what is under the pointer scrolls sideways. Each scroll gesture keeps the
  target it started on until the wheel goes quiet. Space + drag or the middle button pans from
  anywhere. Clicking a pane selects it without moving the view or the caret, and the selected
  pane wears an accent border. Shift+click (on a live chat, its header) or Shift+drag from the
  empty canvas selects several panes, and dragging one by its header moves them all, keeping
  their arrangement, as one undo step. A live pane's "…" holds **Connect to…**: pick another chat
  on the canvas and a message mentioning it is drafted in the pane's composer, asking its agent
  to work with that chat's through `synara_send_message`; nothing is sent until you send it. The
  draft says when the other chat cannot reply (it has less access, or is in a worktree while
  this one is local), and connecting is refused when this chat cannot message the other. An expanded image covers the window containing the chat.
  On the canvas (no text field focused) the arrows, N/⇧N and 1–9 select
  and centre a pane, C centres the selected one, F toggles full screen and Enter puts the caret
  in its composer; Esc leaves the composer for the canvas. Full screen maximizes the pane over
  the canvas (Esc or its button returns to the same view), and its close button only takes it
  off the desktop. The inspector, docked right of the canvas at 100%, is the selected pane's side
  panel: the same tabs (browser, diff, files, terminal, …) its chat has, following the selection
  while it stays open. A pane's side-panel buttons and the usual shortcuts (⌘D, ⌘⇧B, …) open it
  on that pane; the canvas shrinks beside it, keeping the selected pane in view, and its width
  is resizable. Each desktop remembers whether its inspector is open. The middle of the top bar
  holds a scrollable row of desktops, like macOS Spaces (switch, add, and a desktop's menu to rename, tidy up or
  delete it; deleting removes the layout only), each with a dot for work in flight or work that
  needs you. A small dock floats at the bottom centre of the canvas, like the macOS Dock: New chat
  (⌘N while the canvas is open, a pane right of the selected one, or under it on a stacked desktop), Centered mode and the
  inspector; a compact field named after the selected pane's chat ("Reply in …"), which sends
  through that chat's own composer and brings the pane into view if it is off screen (on an
  empty desktop it starts a new chat with that first message; Esc goes back to the canvas); and
  the zoom (− 100% ▾ +, with the zoom menu). If you press Enter again before the pane's composer
  receives the first message, the second message stays in the field. Press Enter again once
  the pane is ready. With five or more panes a minimap in the bottom-right
  corner shows the desktop while the view moves, when zoomed out, or under the pointer (above
  the dock when the canvas is too narrow for both); click or drag it to move. ⌘⌥←/→ (Ctrl+Alt
  elsewhere, the Space shortcuts)
  switch desktops. A desktop's **Tidy up** (Compact, Stacked, By status, By recent activity) lays its
  panes out row by row; Stacked lays them in one column, and new panes then join under the
  others until the desktop is tidied up another way. On the
  canvas ⌘Z and ⇧⌘Z undo and redo layout changes this session (moving, closing and adding
  panes, tidying up, renaming and deleting desktops); closing a pane or deleting a desktop also
  shows an Undo toast. / opens a picker of every pane on every desktop, ? opens the shortcuts
  sheet (its Infinity section lists the canvas keys), and ⌘⌥A selects the next pane needing
  attention, on this desktop first. Panes needing attention that are out of view get a marker at
  the canvas's edge; click it to go there. A thread an agent creates for a pane's chat joins that
  desktop below its parent, linked to it by a line, and the parent counts its children still
  working. While Infinity is open, every chat the sidebar lists under **Priority** (running, waiting
  for you, or finished and unread, in any project) that is on no desktop gets a pane on the
  active one, after its last pane, without taking focus. A pane stays when its chat leaves
  Priority; one you close stays away until its chat runs again or returns to Priority.
  **Centered** mode (L or the dock button) keeps the selected pane in the middle
  even while zooming. A two-finger swipe moves one pane at a time, slowing near the next
  pane so a long gesture stays within that step. Once a swipe picks a chat, keyboard
  shortcuts act on it even as it moves into place. Swipe sideways over the canvas or a chat
  (wide code blocks and tables scroll horizontally first), or vertically outside live chats.
  At a row's end, a longer sideways swipe moves to the next desktop. Space or middle-button
  drag, the minimap and fit all turn Centered mode off. In the macOS app a three-finger
  swipe switches desktops when Trackpad
  settings send it (Swipe between pages with two or three fingers, full-screen apps with
  four). Camera moves, desktop slides and dropped panes follow a spring; Reduce Motion
  crossfades instead. Each pane's header names its project, title and status as the sidebar
  does, with its secondary actions behind "…"; links to other chats open on the canvas. Enter
  puts the caret in the selected pane's own composer.
  **Open in Infinity** in a thread's menu adds it to a desktop and brings it into view;
  a pane whose chat is deleted leaves the canvas. The layout is stored on this client only; the
  undo history is not stored.
- **Inbox** — chats needing attention, running and finished work, review
  requests, and the day’s agent recap, starting at 4am. Inbox also shows today’s due and overdue
  to-dos: add one due today, or select it to edit and delegate through the same card as Tasks.
  **All tasks** opens the complete backlog.
- **Conversation** — user messages, agent responses, plans, tools, approvals, and subagent activity.
  The composer strip shows the live turn's subagents. The Environment panel's **Subagents** row
  summarizes all of them (running, queued, and done); clicking it opens the full list in the right dock,
  where finished subagents stay one click away after the strip hides. In split view, the list
  stays beside the chat in its pane when opening a child or returning to its parent. Failed
  Stop or background requests report an error so the run is not mistaken for stopped.
  In a split view, dragging the divider resizes both chats continuously; releasing it saves the layout.
  A definitive provider failure leaves a **Task interrupted** notice attached to its turn,
  including when no final assistant reply arrives. The notice survives reopening and session
  recovery; a ready connection does not mean the task finished or is being retried. An explicitly
  announced provider retry remains active and shows **Provider retrying**. **Continue task** starts
  a new turn in the same conversation that asks the agent to verify prior operations and resume
  remaining work; that instruction goes to the provider only, so the chat gains no message.
  **Change model** opens the existing composer picker before continuing. Earlier failure notices
  stay in the transcript after later turns. User cancellation keeps its interrupted meaning.
  After an interruption (Stop, quitting the app, a crash, or a restart), an empty composer's send
  button becomes **Resume task** (filled play icon), and Enter does the same. It continues the
  interrupted turn the same way, or sends the newest message again as written when it never
  reached the provider (for example after **Unblock** abandoned a failed send). A resent message
  keeps the plan it implements and its `/computer` access; the click counts as fresh consent, so
  Resume from a remote device resends without computer access. A Stop double-click cannot
  trigger it.
- **Composer** — objectives, attachments, provider selection, model selection, and task controls
- **Terminal** — a real shell opened in the task's working directory
- **Browser** — a shared live page surface for previews, semantic automation, and page-declared
  WebMCP tools. On pre-release desktop builds, **Settings → Appearance → Pinned pages (Beta)**
  lets you add Linear and Notion individually to the rail and chat dock. Each app keeps
  its own tabs across both layouts and uses the browser’s persistent sign-in session.
  A plain link to a pinned app opens the full page. The globe in the header shows tabs
  and navigation. These controls appear automatically on blank tabs and outside the app’s
  origin, including sign-in redirects.

  Pinning an app opens setup for its official MCP connector unless it is already connected.
  The website sign-in and the connector grant are separate. After approval, supported agents
  can use its tools in new chats. Dismiss setup to keep just the page, then choose
  **Connect agents** to finish later. Unpinning a page leaves the connector alone.
  Revoke access in **Settings → Connectors**.

  To add an app, register its stable ID, name, start URL, glyph, exact link origins and MCP
  preset ID (or `null` for a page alone) in [PINNED_SITES](../packages/shared/src/browserSession.ts).
  Use the app’s web UI or a running local web UI on a dedicated loopback origin and fixed
  port. Keep secrets out of the URL. A local server must already be running. A native window
  or MCP endpoint alone cannot supply the interactive UI.

  A pop-out would need its own native view host in the second window. Synara would
  need to transfer the tab, focus and bounds between hosts and restore ownership on close.

- **Diff and Git views** — the changes produced in the environment and the path toward committing or
  opening a PR

You do not need every surface open at once. Bring each one in when it answers a question: what is
running, what changed, whether the UI works, or whether the task is safe to ship.

Desktop quit asks while a chat is running, and only while "Ask before quitting" is on: the
question offers to turn that off, and Settings → Advanced turns it back on. It also asks, even with
the question turned off, when the local backend cannot report what is running; confirming then
quits without stopping anything, and the next launch recovers any interrupted turn. With nothing running it quits
straight away. ⌘Q while the question is open confirms it through the same interrupt and resume
path as the Quit button, and ↩ presses the focused Quit button. On macOS, ⌘Q quits the application
after that confirmation. Cmd/Ctrl+W closes the focused terminal or workspace view, or the active
open chat tab when available. On macOS, closing the window then hides it: the application and its
running chats stay active, and the Dock icon brings the window back. On Windows and Linux, closing
the window quits after the same question, and closing it again while the question is open
confirms it. If no page can show the question, Synara skips it and
quits; it never falls back to a native alert. The quit dialog lists work running on this desktop
and offers to resume eligible turns on the next launch. Background-only tasks are listed but do
not resume automatically. Synara verifies the work against its local backend and asks again if
new work appeared before you confirmed. Work on a remote computer keeps running, and chats you
explicitly stopped stay stopped. A resume claim that still has not dispatched a day later is
dropped rather than retried on every launch. On macOS and Linux, a SIGINT or SIGTERM from a
terminal or a script, such as `bun run canary:stop`, shuts the app down without asking.

After an unexpected server shutdown, Synara automatically continues ordinary chats that
were actively running, using their saved conversation and provider selection. The continuation
asks the agent to verify existing operations before repeating them. It goes to the provider
only, without a chat message; chats resumed after a confirmed quit continue the same way. Chats waiting for approval
or an answer, chats still starting, archived chats, native subagents, delegated tasks, goals,
and managed Hub or automation work are excluded from this fallback; their existing recovery or manual controls
still apply. This starts a guarded continuation, not a replay of an in-flight tool call.

To keep working on another provider account, add and sign in to it under **Settings → Providers**,
then use **Hand off thread → Continue in a new thread** and select that account. The new thread
carries the conversation history and uses the destination account's own credentials. A started
thread's model picker cannot change its account in place.

## Projects

A project is the folder Synara works with. When remote connections are available, **Create project**
lets you name it, choose a computer, and browse a source folder on that computer. A new chat's
**Run on** picker chooses its computer; the project picker then shows that computer's folders.
Existing chats and drafts keep their original computer when you open work elsewhere.

Connected computers share the same Projects, Chats, Pinned, and Activity lists. A remote row names
its computer; opening it changes the selected chat without switching the whole app. Empty remote
folders stay in the project picker until they have a chat, are pinned, or are the active new project.
Projects with the same name or path on different computers remain separate physical folders.

The selected computer also owns chat creation from keyboard shortcuts and search, and terminal
creation from the desktop menu. If that connection is unavailable, these actions ask you to
reconnect instead of creating work locally. Window appearance, zoom, and app keybindings belong
to the controlling app; project-script shortcuts stay with the project on its computer. Opening
Keybindings from a remote chat takes you to the controlling app's settings.

Wherever a project appears (sidebar rows, pinned rail shortcuts, hover cards, search, pickers, and the
Edit project preview), its glyph is the project's local favicon when one is available, with a folder
as the fallback. An emoji, icon, or folder color chosen in Edit project takes priority over the
detected favicon. The folder opens and closes with its sidebar row; a pinned row, or a row showing
any other glyph, adds a chevron for that state. Detected logos must be image files inside the project;
links to files outside it are ignored, and logo documents cannot run scripts.

The project picker shows registered projects and local folders. Creating a task worktree does not
add another project entry. If the current draft already uses an unregistered folder, the picker keeps
that folder visible with its path.

Git repositories unlock the complete delivery workflow:

- Branches
- Worktrees
- Diffs
- Commits
- Pushes
- Pull requests

Non-Git folders can still be useful for simpler work, but they do not provide the same isolation and
review guarantees.

When adding a project, type a source path, a **Clone into** destination, or an additional
folder path on the selected computer to see matching folders. Tab completes a unique folder
or the shared prefix; Shift+Tab moves focus back.
In the host folder picker, Tab and **Go** resolve relative paths from the displayed folder.
When available, **New folder** creates a child there. Creating that folder does not add a
project until you confirm the project dialog. Paths that start or end with whitespace cannot
be registered as project folders.
The **GitHub** source clones and registers a project on the selected computer, using
GitHub access configured there. An unavailable computer or a server without clone
support shows an explanation instead of silently cloning on another computer.
Cancellation recovery keeps an already registered project available; it does not open a chat.

A project can also span several folders, such as a frontend, an API, and a shared package that
change together. Add them under **Source folders** when you create the project, or later from
**Edit project**. One folder is the primary folder: it is the project's working directory and keeps
every single-folder behavior. The agent can read and edit the other folders too.

Multi-folder projects have these limits for now:

- Worktree mode isolates only the primary folder. The chat works in a worktree of the primary
  folder, while the other folders are edited directly.
- Codex, Claude and Antigravity can be granted the extra folders. Other providers refuse the chat instead
  of silently working without them.
- **Edit project** adds and removes the other folders; the primary folder moves only with
  **Change project path**. A running chat picks up the new folder set on its next turn.

Git actions, checkpoint diffs, and file undo cover only the primary folder. Edits in additional
folders must be reviewed and recovered in those folders separately.

## Tasks and turns

A task is the durable container for one objective.

A turn is one cycle inside that task:

1. You send an instruction.
2. The provider plans or acts.
3. Tools and approvals appear in the transcript.
4. The provider completes, fails, or is interrupted.
5. You review the result and decide what happens next.

A long task can contain many turns. Keep follow-ups connected to the same objective; create another
task when the work needs a different owner, branch, or review boundary.

Finished work folds into a compact **Worked for** disclosure above the final answer. Expand it
to read the tools and full narration; turning off finished-turn folding keeps the work visible.
Active turns show **Working for** with a live duration. The running call sits in the working
indicator, while the rest of the current run stays in the transcript as a summary you can expand
to read its commands, reasoning, and details. These labels use the chat font size and
keep the divider below the label, without model badges or completion icons.
**Stopped by you** requires a request explicitly marked as user Stop, followed by an interrupted
outcome for that turn. Agent, automatic, steering, and historical interruptions without that actor
say **Interrupted**; provider failures retain their reason even after Stop intent. Background commands
keep one row as they run and settle; a completion that wakes the provider starts a separate **Resumed**
response with its own live and settled duration, even when the provider reuses the launch's turn ID.
For Claude tasks, a terminal task report wins over late progress and background snapshots. The task
becomes live again only when Claude explicitly starts or resumes it; a new user message does not
require stopping genuinely independent background work.

**Stop** settles the turn once the provider accepts the interrupt and no provider turn is still
running, even if the provider had already finished and its final events are still arriving.
Output that arrives after a turn ended is added to its message without marking it as streaming
again. An assistant item that ends without any text does not add an empty response row.

Chat code blocks above 250,000 characters display their complete source as plain text,
using the same highlighting limit as file previews. Find, Copy code, and soft wrap remain available.

### Composer predictions

Composer predictions show one predicted next message after a turn
settles in the main chat view. The suggestion contains at most 320 characters of
dimmed ghost text in the empty composer, followed by a `Tab` key chip. The ghost text wraps
up to three rows and the composer grows to fit them, switching the single-row composer to
its block layout like a draft that no longer fits one line; a longer suggestion ends with an
ellipsis on the third row. Tab or an unmodified Right Arrow in the focused, empty composer
inserts the full suggestion as an ordinary editable draft with the cursor at the end; Enter
never accepts it, and nothing is ever sent automatically. Typing only hides the suggestion: it
shows again when the composer is empty again for the same turn, and a request still running
when the user starts typing keeps running. Accepting it, or a new turn, ends it.
**Settings → Chat behavior → Show suggestions** (on by default) turns it off. The
`server.generateComposerPrediction` RPC takes only the thread and turn ids and derives
everything else from the read model: it reads the latest few exchanges of visible user and
assistant text and generates through the isolated text-generation path on the chat's own
provider instance. A Git-writing model on that instance takes precedence. Otherwise, Claude
uses Sonnet 5.5 and Codex uses the default Git text-generation model. Other providers with
text generation use the chat's model. The prediction uses the chosen model's lowest catalog
effort. A chat without a stored provider instance id uses its provider's default instance, on
the server and in the client.
The result's `outcome` is `suggested`, `none` (the model had no suggestion), `unavailable`
(a busy or moved-on thread or no usable route before generation), or `generation-unavailable`
(generation may already have run without returning a usable result). The server logs one
content-free reason code per miss. While the composer can show the suggestion, the client
retries pre-generation misses after 2, 5, and 15 seconds. If generation may have run, a
response was lost, or an older server omitted `outcome`, only the first request can be
retried after 2 seconds. Unanswered turns can try again when the chat is reopened.
Suggestions live in memory only. The window's session storage remembers when a suggestion
was accepted or the model had none. Older session data also treated failed attempts as
settled, so the new storage starts fresh. This can also make previously accepted turns eligible again.
The `server.getEnvironment` descriptor advertises RPC support as
`capabilities.composerPredictions`. Older servers may omit the capability.

### Message trail sound

Message trail sound is opt-in under **Settings → Chat → Message trail sound**
on macOS desktop. It follows system audio (macOS 14.2+),
the microphone, or both. The desktop IPC handler refuses other platforms,
and the web hides the selector on hosts without a supported desktop bridge.
Only loudness levels are sent to the trail, and the reader stops when the
visible trail no longer subscribes. First use can request macOS audio access.

### Artifacts

Ask a provider with Synara thread tools to “make a local website from this
report, with tabs for results and methods.” A local HTML website is available
without Alto. **Open** on the chat card previews the page in the right dock on
desktop. Ask for changes in chat or use **Export HTML** to save a file. The
agent can show a self-contained HTML page with `synara_show_visual` and
`website=local`, then retrieve that copy with `synara_read_website`. Ordinary
inline charts and workspace files keep their normal behavior.

**Make public** opens a sharing confirmation for Alto subscribers. Synara
creates a private Artifact from the selected local page. Only **Publish page**
uploads it. Closing the confirmation leaves the draft private. You can also
ask “Turn this website into an artifact so I can publish it.” A provider can
pass the local page’s ID to `synara_write_artifact` as
`localVisualId`. Conversion preserves the original and never publishes. Without
Alto, **Make public** opens a dialog with **Keep local** and **Upgrade to Alto**.
Neither action converts the page or uploads its contents. An explicit
request to share without Alto can show the same local-only explanation with
`website=share`.

For a new Artifact, ask for a shareable report directly. The page opens in
the desktop chat’s right dock. **Open** brings back its latest revision.
Select **Comment on an element**, click the part you want to change, and choose
**Add to chat**. The comment appears in the composer for you to review and send.

The agent creates a private draft using `synara_write_artifact`. It can read the
current revision with `synara_read_artifact` and supply that revision when editing.
Drafts belong to the chat, account, workspace and execution host. Use a single
self-contained HTML file with inline CSS and scripts, or JSX defining `App` with
the supplied React runtime. External assets, packages and network requests are
blocked. The draft limit is 256 KiB including JSON escaping.

**Share → Publish page** uploads the displayed revision to the
[account service](../apps/api/README.md#artifact-publications). Hosted links use
`https://artifacts.trysynara.com/a/<uuid>`. Anyone with the link can view its content, inspect the embedded data and interact with controls
without signing in. Each visit starts with fresh state. Only the creator can
publish changes. Review all embedded data before publishing. The chat and
element comments stay private unless you include them in the page itself.

Edits stay private until you choose **Update public page**, which keeps the link.
**Revoke link** disables future visits. Publishing again creates a fresh link.
Revoke before deleting the chat, since deleting a local draft leaves the public
snapshot online and removes the chat’s sharing controls.

On a paired iPhone, **Open** shows the local website full screen. A local
pairing can preview websites without Alto. Managing private Artifacts and
links requires a verified Remote connection for the creator’s account.
The computer checks the current account and subscription before publishing.
**Comment** adds a proposed edit to the composer for review.

For development, choose **Preview website** in the chat menu or tap an HTTP
localhost link with an explicit port. The paired computer must be online and
the listener must run inside the chat’s project or worktree. This preview
supports read-only HTTP requests for the selected server, up to 3 MiB per
resource. Use **Reload** after edits. Redirects, cookies, external assets,
WebSockets and form submissions are unavailable. A live server is never
published. To share a result, ask for a self-contained website in chat.

If Alto expires, signed-in creators can still open and export their local copy
and revoke a link. Editing an Artifact, commenting and publishing require Alto.
Public hosting pauses after the renewal grace period and resumes when the
account regains access, unless the creator revoked the link.

### Inline visuals

In Synara, an agent can answer with a visual inside its reply: headline numbers, a bar or
line chart, a table, a side-by-side comparison, a checklist or step list, a note, a small
calculator, follow-up choices, or tabs that combine them. Ask for one ("show this as a chart") and
the agent calls the `synara_show_visual` tool, then places the visual in its answer like a
paragraph, with text before and after it. This works with every provider that has Synara's thread
tools (see [Providers](providers.md)).

Most visuals are component specs: the agent sends data, and Synara draws it with its own
components, so a visual matches the app, the current light or dark theme, custom theme colors, and
the chat font size. Data in a visual sits in one panel under its title, with an optional subtitle and
a source line at the bottom; **Copy data** copies it as Markdown tables and **Expand** opens it
larger. One headline number can lead the panel. Bar charts can compare before and after on each
row, with the change in percent colored when the agent says whether lower or higher is better.
Table cells can show status labels. Tables sort when you click a column header and fold after ten
rows; wide tables stack each row into a card in a narrow chat.
Calculators recompute as you move a slider or type a value. Checklists can be ticked. Clicking a
follow-up choice sends it as your next message, or adds it to the composer for review if it already holds text, attachments, or context. What you change in a visual is kept while you scroll. Anything the components cannot draw,
such as a diagram, the agent sends as a self-contained HTML page instead; the rest of this section
covers those pages.

While a turn runs, a visual its answer has not placed yet waits for that answer, so the reply
does not jump. A visual the agent never places appears above the answer, under **Worked for**,
when the turn settles. Expanding or collapsing **Worked for**, or the turn settling, never
reloads a visual.

An HTML page has no border, caption, or card of its own. It sits on the chat background, spans the
reply column, and lines up with the reply text; its title is the name screen readers announce.
Plain headings, tables, buttons, inputs, and selects inside a page already look like Synara,
with a visible keyboard focus ring. The tool also tells agents to draw at natural size: text that
never scales with the column, SVG at its own size, and charts sized to their data. That guidance
shapes the page; Synara does not rewrite it. Pages follow theme and font size changes without
reloading.

Scripts in a visual run in a sandboxed frame with its own origin. They cannot read Synara's
pages, your session, or your files, or open windows or dialogs, and the page's fetches and remote
scripts, fonts, and images are blocked. WebRTC entry points are removed before page scripts.
A visual that tries to navigate
stops and offers **Reload**: the desktop app refuses the navigation before the request. HTML
execution also works in connected-computer chats inside the desktop app: the owning computer
supplies the document, and the desktop controller's navigation guard protects its frame.
Execution is disabled in plain browsers, including browser-hosted connected-computer chats;
use native component specs there instead. HTML pages
cannot open external links through the host. Hover
a page to copy its source or reload it. Each page is limited to 256 KiB and each component spec to
64 KiB, and a turn can show at most six visuals. A turn you stop after it showed a visual ends with the stop line below that
visual.

The transcript keeps following the end while a visual grows if you were at the end; scrolling
up, including over a visual, leaves you where you are. A visual that is no longer available
(for example after its thread was deleted) shows **Visual unavailable.** Deleting a thread
deletes its visuals, and undoing a turn removes that turn's visuals from the conversation.
Visuals are not included in thread exports; an exported answer shows the `synara-visual` block
that placed one. Far-off HTML pages are unloaded as you scroll, so an interactive page restarts
when you come back to it.

If a connection drops while sending, Synara shows **Checking message delivery…** while it checks the original
command's durable receipt. An accepted message is retained without resending it to the provider.
If it was not accepted, Synara records a rejection that also blocks a delayed copy, then restores
the draft for retry. This recovery requires a server advertising `orchestration.turn-dispatch-settlement`;
older servers retain their existing error handling. If recovery reaches a server without that capability,
Synara reports that delivery is still unknown; reconnect to an updated server and check the conversation
before sending again. Socket recovery restores active subscriptions
and reports the connection as open only after the feature socket answers.
Recovery snapshots include the last projected rollback or revert, so messages removed while a
client was disconnected do not reappear. Ordinary refreshes still preserve newer streamed text.

Thread runtime errors appear above the transcript. Use **Show details** to read the full error
or **Copy error** to copy every line. **Unblock thread** is available for provider-delivery
quarantine; it abandons the ambiguous delivery rather than resending it. The error banner does
not offer a generic Retry because an error message alone cannot prove that resending is safe.
A Stop that was still being delivered when the server exited does not block the thread: the
provider session it was sent to belonged to that server process, so the next start settles the
Stop without resending it and clears a block an earlier version left for that reason.

Messages queued above the composer while a turn runs are sent one by one after it completes.
If you press Stop, or the turn fails or hits a usage limit, the queue pauses instead: it
stays visible with **Queue paused** and the reason. **Resume** sends the queue in order;
if the provider session stopped, it starts the session again once the server connection is open.
**Edit** moves the next queued message back into the composer. Sending a new message
yourself goes first, and the queue resumes once that turn completes. The pause is per
thread and survives a reload. A message already shown in the conversation was accepted by
the server rather than queued here, and the server still sends it after a Stop.

Send waits for selected images to finish preparing. If preparation fails while a send is waiting,
the message stays unsent and its text and successfully prepared attachments remain in the composer.
Select a readable image before retrying; a failed intake does not block later valid sends.

Turn off **Settings → General → Move sent messages to top** to keep new messages at the bottom
of the conversation and follow replies as they stream.

**Settings → Providers → Resume after usage limits** is off by default. When enabled, a supported provider's definitive failed turn with a known future reset can schedule a server-owned continuation in the same task. The failed turn remains in the transcript. The task shows its reset time, and **Stop** cancels that recovery episode. The owning computer must be running; desktop, web, and iOS clients can disconnect. A restarted host restores pending waits. It cannot wake a sleeping or powered-off computer. A Stop issued while a send is still being accepted also prevents that send from scheduling a recovery later.

The continuation checks the saved conversation and workspace before repeating operations. Already accepted user messages take priority. Manual sends, Stop, pause, archive/delete, goal changes, model/account/route changes, or disabling the setting cancel the pending recovery; re-enabling does not restore cancelled waits. Unknown resets, an uncertain delivery, and providers still performing their own retry remain under existing manual or native recovery controls. Unsent composer drafts stay on their client.

For work that should continue across several turns, set a deliberate
[thread goal](https://www.trysynara.com/docs/features/thread-goals). A goal can continue after a
clean turn, but queued user work, approvals, questions, interruptions, failures, and pause rules
remain in control.

Hosts advertise `orchestration.thread-goal-visible-start` when they accept
`goalStartBehavior: "start-with-message"`. Native clients use it only for a new,
idle goal outside Plan mode, so the visible message and first turn request are
committed together. Older hosts keep the existing goal path; this optional capability does
not change the required protocol revision or require re-pairing.

Use a [thread fork](https://www.trysynara.com/docs/workflows/forks) when a new task should inherit
the conversation or split from one exact turn. Use a
[handoff](https://www.trysynara.com/docs/workflows/handoffs) when another provider should continue
the same task and ownership boundary.

Use **Snooze** in a thread's context menu to return to it in 30 minutes, 1 hour,
2 hours, or tomorrow at 9am. It moves to **Snoozed** and leaves ordinary thread lists
and attention badges until the reminder is due. **Return now** cancels the snooze;
choosing another time reschedules it. Snoozing preserves any running agent work.
Sending a new message also returns the thread to the list.

When due, the thread returns to recent activity and Synara shows a reminder using
your notification settings. If Synara and its server are closed, the overdue
reminder is recovered when they start again.

**Auto-fix CI** in the Environment panel's pull request menu watches open PRs
for this chat, including other PRs in its stack. One chat can own the active watch for a
PR. A paused watch releases ownership; resuming it requires that no other chat owns it.
The server checks every minute and starts at most one fix turn for each failing commit,
using the chat's permissions. It waits for active turns, background tasks, approvals,
questions, and Plan mode. Switching to another PR requires a clean working tree; the fix
request names the canonical GitHub PR and asks the agent to verify its commit before
editing and restore the original checkout afterwards. A failure streak allows three
attempts. Green checks reset the attempt budget even after a rerun on the same commit.
After a turn finishes, the watcher allows a minute for GitHub to report a pushed head.
If the head still has not changed and CI is not green, or a request has no accepted durable
command receipt after restart, it pauses with a transcript notice. Turn it
on again to resume. Turning it off cancels pending watch decisions, and closed PRs stop
being watched. Stable does not start this watcher or accept its RPC operations.

Starting a Side chat copies the source chat’s completed user and assistant messages on the host,
including attachment references and messages outside the current chat window.

Sidechats keep the source chat's project, folder, branch, and Local/Worktree environment. Their
empty view shows the composer without the new-chat welcome screen or independent project, folder,
branch, Local/Worktree, or Temporary controls.

Sidechats inherit the source chat's selected permissions, including Full access. Approve for me
is preserved when the selected provider and model support it; otherwise the sidechat uses Ask for
approval. You can change a sidechat's permissions independently after creating it.

A sidechat can also stand alone, with no source chat: **Ask** on a Code review item opens one about
that pull request or issue. It has no transcript to import and no permissions to inherit, so it
starts in Ask for approval, runs in the project's own checkout without switching branches, and
is told to treat the item's text as untrusted reference data. Like any sidechat it stays out of
the thread list and expires after the inactivity window set in Settings → Conversation
(1 hour by default, 24 hours, or never). Its empty view likewise shows only the
composer and keeps the workspace assigned by Code review.

## Code review

Code review lists the open or closed pull requests and issues of the GitHub repositories behind
your projects: each project contributes the repository of its current branch remote (or
`remote.pushDefault`, then `origin`), and **Include fork upstreams** in Settings adds its other
GitHub remotes. Two projects on one repository share one list. Filters (kind, projects, state,
involvement, labels) stay local and are remembered; GitHub is refreshed about every five minutes
while the page is visible, on window focus, and with the refresh button.

**Merged** narrows the loaded closed list to merged pull requests. Its counts reflect matching
loaded rows, and its refresh uses the same closed cache. The first-50 cap applies to closed
pull requests before this local filter, so it does not fetch a separate page of 50 merged items.

Every item offers three actions:

- **Send to agent** opens a new draft thread in the item's project with the item attached as a
  card. A pull request card passes its URL to the agent, without copying its description or
  discussion into the prompt. Synara reuses an existing worktree for its branch. Otherwise it
  checks out the branch using the project's Local/Worktree preference, falling back to
  **Settings → General → New threads**. If that branch name belongs to a known different
  fork's worktree, Local reports the conflict; choose Worktree to keep the two separate.
  A progress notification shows checkout preparation and chat opening; background Git
  refreshes do not delay the prepared draft. You write the instructions and send; nothing
  starts on its own. When the repository belongs to several projects, you pick the project.

- **Ask** opens a standalone sidechat about the item in a dock beside it, so you never leave
  Code review. Asking again reopens the item's live sidechat; `mod+alt+s` toggles it and Escape closes
  it. In a chat thread's pull request panel, Ask uses that thread's own sidechat instead.
- **Open on GitHub**.

Projects whose preferred remote is on GitLab also list that project's issues, read-only, through
the GitLab CLI (`glab`) and its saved login for the remote's host. Use
`glab auth login --hostname <host>` to configure the login. A remote counts as GitLab on GitLab.com,
on a host named after GitLab (`gitlab.example.com`), or on any other host `glab auth status` is
signed in to. A GitLab issue shows its title, description, labels, and an **Open in GitLab** link.
Comments stay in GitLab, and pinning is available for GitHub items. If a repository is unavailable,
the inbox warns about it and continues to show available items. Use `gh auth login` to configure the
GitHub CLI. GitLab merge requests remain in GitLab.

## Environments

A task runs in one of two common environments.

| Environment    | Use it when                                                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Local checkout | One task owns the repository and you intentionally want it to edit the currently checked-out working tree                                     |
| Git worktree   | Another task may touch the repository, you want an isolated branch, or you want to discard an experiment without disturbing the main checkout |

A worktree is another working directory attached to the same Git repository. It shares repository
history while keeping files and branch state separate.

New worktrees start from the base branch you last picked for that project. Until you pick one, or if
that branch no longer exists, they start from the branch checked out in the project folder.

Before creating a chat's worktree, Synara fetches that base branch from its remote. If your local branch
has no commits of its own, the worktree starts from the newest remote commit; your local branch does not
move. If it has unpushed commits, or you copy uncommitted changes into the worktree, it starts from your
local commit. When the remote does not answer within 5 seconds, Synara uses the last version it fetched.
Turn off **Fetch before creating worktrees** in **Settings → Storage** to always start from the local
branch as it is.

If the project has a setup action, it runs in the new worktree before the first message is sent. From
the desktop app it runs in the chat's terminal. From a paired iPhone or iPad, and for automations and
agent-created tasks, the host computer runs it in the background with the same `SYNARA_PROJECT_ROOT`
and `SYNARA_WORKTREE_PATH` variables, for up to 10 minutes. It keeps going if the phone disconnects.

When a managed worktree copies changes from an existing checkout, untracked nested repositories and
linked worktrees stay in the source checkout. Relative symbolic links remain relative in the new
checkout.

Read the [Git worktrees guide](https://www.trysynara.com/docs/workflows/worktrees) before starting
several tasks in the same repository.

### Cleaning up worktrees

Deleting a task offers to delete its worktree when no other task uses it. Turn on **Delete worktree
on archive** in **Settings → Storage** to remove a finished task's clean checkout after its Undo
period ends. If another task still refers to the checkout, the session has not stopped, or Git finds
uncommitted changes, the checkout stays. Automatic archive cleanup preserves its branch so commits
remain recoverable. Restoring an archived task later restores its conversation, but a removed
checkout must be recreated from that branch before work resumes. Automatic retention keeps the 15
most recently archived worktrees and snapshots older ones before removing them; those snapshots
expire after 30 days.

**Settings → Storage** shows how much disk space Synara uses, split by worktrees, database, backups,
agent accounts and other files. **Graph** draws every project with its worktrees around it, marks the
ones a running task is using, and shows space being freed during a cleanup. Every part of it opens:

- A project or a group of small worktrees zooms in to show only its worktrees. Go back with the arrow,
  the path at the top, the total in the middle or Escape.
- A worktree shows its status, its tasks and the folders that take up most of its space. Dependencies
  shared with another checkout are not counted.
- The total, or **Other files** in the legend, shows the database, backups, agent accounts, attachments
  and logs.
- Any other legend entry highlights the worktrees with that status.

**List** shows each managed worktree with its size and whether it is safe to delete. Narrow windows
always use the list. A worktree is safe when all of these are true:

- No active task or project uses it. Archived and deleted tasks do not count.
- Git finds no uncommitted changes, and its commits are on a branch or tag.
- It is more than 24 hours old, or an archived task used it.

**Free up** in the graph and **Delete safe** in the list remove only those worktrees. After zooming in,
**Free up** covers only what is in view. Synara checks each one again just before deleting it and keeps
its branch and its archived tasks. Files Git ignores, such as `.env` files, are deleted with the
checkout. To delete any other worktree, select it in the graph or open its **…** menu in the list: this
also deletes its archived tasks, the recovery snapshots cached for that path, and anything not committed
to a branch. Its branch stays.

Worktree sizes are estimates. On macOS, Synara clones dependencies without copying them, so it leaves
`node_modules` out of the size except for build caches. Dependencies installed separately in a worktree
are not counted either, so deleting it can free more than the page shows.

![Delete worktree on archive setting](assets/worktree-cleanup/1-setting-delete-worktree-on-archive.png)

## Providers, models, and sessions

A provider is the coding-agent runtime Synara operates, such as Claude Code, Codex, OpenCode, Cursor,
or another supported integration.

The provider supplies:

- Its authentication
- Its available models
- Its own tools and permissions
- Its provider-specific session behavior

Synara supplies the shared workspace around it:

- Durable tasks
- Conversation and activity presentation
- Terminals, browser, files, and diffs
- Git environments
- Approvals and user input
- Handoffs and orchestration

Each task owns a provider session. Available models and controls can differ because Synara discovers
capabilities from the installed runtime and account.

Provider quota warnings live under **Environment → Usage**, on the active account's row. Approaching
limits update that row and mark the Environment toggle. Editor and embedded chats keep the composer
warning when they have no Environment panel. The rate-limit warning setting applies to both
surfaces. Blocking limits remain visible near the composer and in activity history. New allowed
updates and elapsed reset times clear the current warning.

Codex's opt-in unstable-feature startup notice stays in native diagnostics. Actionable runtime and
configuration errors remain visible.

## Handoffs

A [provider handoff](https://www.trysynara.com/docs/workflows/handoffs) lets another supported
provider continue the same task and working environment using the context Synara passes to it.

Use a handoff when:

- Another provider is better suited to the next phase
- You want an independent implementation or review
- The current provider is unavailable or rate-limited
- You want to continue without manually rebuilding the task context

A handoff does not remove the need to inspect the diff or verify the new provider's work.

## Git, checkpoints, and review

Synara treats Git as the durable review and recovery layer.

The intended loop is:

1. Begin from a known state.
2. Let the task change the environment.
3. Inspect the diff.
4. Run verification.
5. Commit only the intended changes.
6. Push and open a pull request when appropriate.

Create PR can include uncommitted changes and create a feature branch from the default branch.
When you supply a PR title, Synara also uses it as the commit message unless a separate commit
message was supplied. Providing both the title and description skips text generation for this flow.

By default, the description of a pull request Synara creates ends with a "Created with Synara"
link. Turn this off with **Add Synara attribution** in Settings. Synara never adds it twice and
never edits an existing pull request; commits and branch names are not changed.

Failed commit, push, and PR actions show the failed step and a copyable error until dismissed.
Each action keeps its own error details when you switch workspaces and start another action.
Codex text generation stops on a terminal `ERROR: ... 401 Unauthorized` diagnostic; transport
fallback warnings remain recoverable. Cleanup preserves a recognized authentication error even
when its grace period extends past the request deadline, and reports termination failures. Check
the selected account or provider credentials in Settings before retrying. A failed PR step can
follow a successful commit or push, so inspect the current branch before retrying.

Synara's checkpoint and revert controls can help recover task work, but committed Git history remains
the strongest boundary for important changes.

For providers whose live changes Synara captures from Git, an individual **Turn** diff can show
its latest completed file-tool snapshot before the turn finishes. It updates when the next snapshot
is published, survives reconnects, preserves Ignore whitespace, and switches to the final checkpoint
after capture succeeds, including interrupted turns with a captured exact baseline. A failed terminal
capture retains the last preview; later events cannot recapture work for the settled turn.
It does not read uncaptured worktree edits on demand. Codex cumulative turn patches can also appear
before completion: Synara applies the exact journal revision to its captured turn-start baseline in
a private Git index, preserving Ignore whitespace without reading later checkout edits. A missing
baseline, mismatched patch, compacted payload or older event without integrity metadata remains
unavailable until a fresh complete update or final checkpoint. **All turns** still uses completed
checkpoints; a live preview is not proof that a turn finished.

Turn and thread diffs, their changed-file lists and file Undo leave out history the task only moved
onto: a merged, pulled, rebased or checked-out branch, or a reset to an existing commit. Synara
records `HEAD` and a worktree reflog anchor on each checkpoint. It omits a path only when it was
clean at both ends and its final content matches a change brought in by existing history. When a
merge or rebase produces new commits, its incoming branch must have changed that path since the
common ancestor. Local edits, conflict resolutions, commits made during the turn and uncommitted
work a reset discarded stay visible. If Git history between the anchors is unavailable or
ambiguous, Synara keeps the full diff and refuses file Undo when the patch overlaps changes
between the recorded HEADs. Older checkpoints without a recorded HEAD keep the full diff.

File Undo and thread revert refuse to change a workspace while another thread has an active or
pending turn in that same Git checkout. Symlinks and nested folders share this protection;
separate Git worktrees remain independent. Stop the active turn before retrying Undo.

Pre-turn checkpoint and Hub output baselines share a five-second preparation budget, including
queued work. Operators can set `SYNARA_PRE_TURN_BASELINE_TIMEOUT_MS` from 1,000 to 30,000 milliseconds;
invalid values use the default and positive values are clamped to that range. When preparation fails
or the combined budget expires, Synara reports unavailable baselines and preserves independently
completed results. The Hub output worker reports completed, not-applicable and failed preparation separately;
failed or inapplicable preparation is never presented as a preserved baseline. The provider starts
after cancellation cleanup finishes, which can extend beyond the preparation budget; an absolute process-cleanup bound has not been verified. A bounded exact-ref
check after cleanup recognizes a checkpoint published just before cancellation. Initial and later
baseline notices share one message or turn identity. A stored initial notice suppresses redundant
later notices; concurrently published native notices may retain the latest owner's detail in that row.
Missing-baseline status stays on
Environment's Changes row for the latest turn instead of repeating among tool calls; actual capture
and revert failures remain in the transcript. The stored diagnostic and missing-checkpoint state
are preserved.

Synara never reconstructs the initial state from files the provider may already have changed.
Native provider turns, including native child turns, may begin without Synara's pre-send preparation;
Synara never takes a replacement capture. Expected missing-baseline notices for native children are
suppressed when they have no independent send, while failures of their own sends and actual capture
errors remain visible. Diff and file undo that require an exact initial checkpoint remain unavailable,
and Hub output discovery is unavailable for turns without a prepared Hub baseline. File Undo
also refuses an earlier turn when a later managed checkpoint has no initial baseline, before changing
files or checkpoint refs. The worker is named `HubOutputReactor`; legacy `studio.*` RPC and
activity keys remain unchanged for client and persisted-history compatibility.

### Linked pull requests

A chat keeps a list of the pull requests linked to it, each with where the link came from:

- **Created**: the Create PR action (linked by the server, so a closed window cannot drop it), or
  an agent's `gh pr create` that Synara recognized in the command output.
- **Agent**: the agent called `synara_set_thread_pull_request` for a PR it created, took over, or
  pushed to. Agents link every PR of a stack and do not link PRs they only read or review.
- **User**: you linked it from the Environment panel, or pushed to its branch with a git action.
- **Checkout**: the chat was started from a checked-out PR, or from another chat's workspace
  together with that chat's current PR.
- **Branch**: Synara found a PR on the chat's branch at the end of a turn.

Linking adds to the list; it never replaces another PR. Branch discovery only manages its own
links, so a PR linked any other way stays with the chat after the branch changes, and the
sidebar badge keeps showing it. The current PR is the open one (the most recently linked open
PR for a stack), otherwise the most recently linked one. The server refreshes the state of open
linked PRs (every few minutes, faster for active chats) and stops once a PR is merged or closed;
a failed refresh keeps the last known state.

The Environment panel's pull request section shows the current PR and lists the other linked
PRs. **Link pull request…** links a PR by URL or number, and **Unlink from this chat** removes a
link without closing or changing the PR on GitHub. An unlinked PR is not re-added automatically
by branch discovery or command recognition.

## Hubs

A hub is a coordinated home for related work. You talk to one coordinator conversation, and it
answers directly or starts threads (tasks) that run in parallel — in the hub's own folder or in
linked repositories. Every thread in the hub receives the hub's instructions and memory, and
files the threads deliver collect in a Git-versioned Library. A hub needs no repository, so it
also suits non-code work. Delegations preserve the original request and attachments, and durable
task cards show their queue state and progress under the request. New Hubs run up to three workers
at once by default; the General settings allow one to eight. Read the [Hubs guide](./hubs.md) to set
one up.

## Parallel work

Parallelism is useful only when ownership is clear.

For many independent tasks in one project, type `/swarm` and an objective in a project chat. The
agent proposes a plan, and workers start only after you approve it. Read the
[Swarms guide](./swarms.md) for limits, the usage stop and verification.

Good parallel tasks:

- Touch independent files or subsystems
- Use separate worktrees
- Have explicit objectives
- Produce independently reviewable results

Risky parallel tasks:

- Modify the same files
- Share one local checkout
- Depend on unstated assumptions from another task
- All attempt to "finish the feature" without distinct ownership

Read the [parallel agents guide](https://www.trysynara.com/docs/workflows/parallel-agents) before
scaling beyond one task.

## Useful shortcuts

`mod` means Command on macOS and Ctrl on Windows or Linux.

- `mod+n` — create a task
- `mod+j` — toggle the terminal panel
- `mod+d` — toggle the diff view
- `mod+shift+b` — toggle the browser
- `mod+\` — split the current view
- `mod+1` through `mod+9` — open a numbered sidebar thread. Hold `mod` to show the
  default numbers in the classic and Activity views.
- `mod+alt+a` — open the next chat that needs you: one waiting on an answer first, then
  unseen work. Repeated presses advance through that urgency order and wrap after the last
  actionable chat, independently of Priority's held row order.

Every split chat has an **X** in its header to close it. Closing an ordinary pane keeps
the remaining chats and preserves focus on a surviving chat. Closing a forked Side
returns to its source; a standalone Side in a non-source pane returns to the split’s
source. Split headers keep the diff panel toggle without showing change totals,
and omit expand and replace controls.

Check the [keyboard reference](https://www.trysynara.com/docs/reference/keyboard-shortcuts) for the
complete current list.

> **The rule that matters most:** a task is complete only after you understand and verify its result
> — not when the provider reports that it is finished.

## Canvas

Open **Synara Design** from the sidebar to browse every design, artifact, image and PDF from
your chats, filtered by type. Artifacts, images and PDFs are available to everyone. Designs are
named works with folders and an Archive. Works
exist independently of chats and can optionally reference a project. Each work has
ordered pages, its own saved camera and a native chat panel. Continue an associated
chat or start another; the normal composer, approvals and provider lifecycle apply.

Ask an agent to **use Synara Design** to find or create a work. Agents publish HTML/CSS
views and update individual child layers by persistent ID. Users edit them with a
design editor (layers, inspector, comments, export) beside the chat. Changing a
heading does not replace its siblings or reset frame placement. Designs are static and
isolated from the host.

Designs are part of Synara Alto (Pro), in every flavor. Without Pro the Designs tab shows
**Upgrade to Alto (Pro)** and the rest of the page keeps working; saved works are kept and return
with Pro.

The work stays on its execution computer and uses that app's separate Stable or Beta
state home. Documents from the earlier canvas format are not migrated. See
[Synara Design](design-canvas.md) for ownership, tools, persistence and verification.

## File previews

File and explorer panels can expand across the chat area. Restore returns to the
split layout; closing the last maximized panel returns to the chat. Closing the
last panel in the ordinary split layout keeps the panel launcher open.

Editable workspace files autosave after a 400 ms pause in typing. Save or
Cmd/Ctrl+S saves immediately. The file editor, diff editor, and explorer share
the same buffer and writer for an open file. Successful saves update Unstaged
changes; they do not stage the file. Switching files, navigating to another
page, and sending a prompt wait for pending editor saves.

If a write fails or the file has changed on disk, autosave stops and keeps the
draft. Save errors stay visible until resolved. Retry Save after fixing the cause,
or use Reload from disk and confirm discarding the draft before leaving or sending. Reload
discards the draft; an explicit Overwrite action in the full editor bypasses the
version check. Drafts retained after a panel closes live only in the current app
session, so they are not crash recovery backups.

Markdown previews support basic workspace Wiki links: `[[notes/design]]` opens
`notes/design.md` from the workspace root, and `[[notes/design|Design notes]]`
uses an alias. Include the extension for other files, such as `[[guide.pdf]]`.
Regular Markdown links remain relative to the document directory. Code, escaped
Wiki syntax, embeds, and heading/block links are left literal; this is basic file
navigation rather than full Obsidian support.

### Sending files to a connected computer

A photo or file is uploaded to the computer that owns the conversation before
its message is sent. The message references that managed upload; a path on the
controlling device is not a path on the destination computer. Changing the
selected computer does not retarget an upload or its cancellation.

Desktop remote workspaces use the controlling window for authenticated file
transfers. Workspace frames receive only the requested resource bytes, without
native credentials or a broader filesystem grant. Image previews load near the
viewport and release their temporary bytes after scrolling away.

### Images in chat replies

Images stay at their original positions in the reply. When a completed reply
references an eligible local image, the host can retain a private attachment
snapshot with that message. This snapshot remains available after the original
file or worktree is removed; it uses the conversation's computer and attachment
storage, rather than uploading the image to a public service.

Local references without a retained snapshot still need their original file.
Relative paths are resolved on the conversation's host, using its workspace and
registered Git worktrees. Recovery grants access to one canonical file, not its
parent directory. Symlinks cannot widen the relative-reference boundary.

Use **Retry** on a failed image preview after the file becomes available or the
host reconnects. Retrying renews an expired file grant when needed. Image previews
do not poll in the background. A missing original cannot be recovered when no
snapshot was retained; older replies may therefore still need the original file.

### Terminal panels

Each chat has one main-view terminal panel and can have multiple independent
terminal tabs in its right dock. Every **+ → Terminal** creates a new dock tab
with its own shell session. Switching tabs preserves their sessions; closing or
exiting one terminal leaves the others running. Dock tabs and session identities
are restored after reload. Terminals have no nested tabs, groups, splits, or bottom
drawer. Opening the main-view terminal again focuses its existing session.
The right dock remembers its resized width per chat across thread switches,
panel tab changes, closing and reopening the dock, and reloads. Closing the last
tab collapses the dock. When a smaller window cannot fit that width beside the
composer, the dock temporarily uses its opening width and restores the saved
resize when space returns.
Project actions open a fresh session in the right dock with the requested working
directory and environment, keeping the center chat unchanged, including in split
chats. They replace only the selected idle dock terminal; its busy command must
be stopped before another action runs there. Other dock sessions remain running.
On upgrade, the last active terminal is retained. Retired nested sessions are closed only when the
server verifies they are idle, preserving their saved history. Busy sessions or
sessions whose activity cannot be checked remain pending for the next mount.
Project actions use the same server check, including after reloading the app.
Opening a workspace path verifies on the server that the shell is idle before sending navigation input.
A failed explicit close keeps the terminal visible and usable. Reopening after close or shell exit uses a new session identity so delayed cleanup cannot terminate the new shell.
