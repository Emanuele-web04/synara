# Import from Codex and Claude Code

Codex and Claude Code conversations enter Synara through one engine. There are three ways in:

- **Import projects from…** in the command palette asks for Claude Code, Codex, or both, then opens
  the Import projects dialog for many projects at once.
- **Import thread** in the command palette (keybinding `sidebar.importThread`) imports one chat.
- First-run onboarding offers an import step when Codex or Claude Code is connected.

Discovery reads local history stores on the machine running the Synara server. A browser connected
to a remote server sees that server's stores. Codex's configured home and `CODEX_SQLITE_HOME`, and
Claude Code's `CLAUDE_CONFIG_DIR`, are respected. Cloud-only conversations are not supported.

## What an import does

- A project links the existing folder. Nothing is moved, cloned, or created on disk.
- Each conversation becomes an independent provider-native copy. The original is never resumed,
  appended to, moved, or deleted.
- By default the copy continues with the account (provider instance) whose history store it was
  found in. Another account can be chosen where one is possible (see below).
- Synara stores new Codex copies in its own server data. Imports and later turns use that copy
  without adding conversations to the source Codex history.
- A Codex conversation with paginated history (the Codex desktop app's format) continues from the
  conversation it was forked from instead of copying it. Synara therefore also keeps a private
  snapshot of the source, and of any conversation that source was forked from, next to the copy.
  Importing it again after it grew replaces that snapshot with the longer one.
- Imported copies start in approval-required mode.
- Imports are idempotent. Importing the same conversation again returns the existing Synara chat.

Codex and Claude conversations from the same canonical folder are grouped into one Synara project.
Existing Synara projects keep their names, settings, and conversations. Equal names or Git remotes
alone do not make two folders the same project. Existing Git worktrees keep their task working
directories. Codex projects with multiple roots are listed as separate folders.

## Continuing with another account

The account a copy continues with can differ from the account it was found in:

- **Claude Code:** any enabled Claude Code account. The copy is made inside the store that holds
  the original, then moved (with any folder named after the copy) into the chosen account's store
  under the same project folder name, keeping its session ID. A rename is used on the same file
  system; otherwise the copy is written, flushed and verified before it leaves the source store.
- **Codex:** only enabled accounts that read the same history store (the same base `CODEX_HOME`).
  The selected account supplies the Codex settings and authentication. The copy and its
  continuation stay in Synara's storage. Other Codex accounts are refused with an error naming
  both stores.

The original conversation never moves and is never resumed. Credentials are not read or copied. The
native copy is bound to the chosen account before it moves, so it stays hidden from discovery in
either store, and a retry finishes an interrupted move instead of making a second copy. An
interrupted import always finishes with the account its first attempt chose, even when the retry
names another one. Onboarding always uses the default.

## Import projects dialog

Scanning starts when the dialog opens. **Refresh** rescans.

### Accounts

The left rail lists one row per Codex or Claude Code account, with its history store path (shown
with `~`) and conversation count. Checking or unchecking an account filters the list and what gets
imported.

- Every enabled account is scanned with the same home and environment it runs with.
- A disabled non-default account is listed as **Account disabled · Enable**.
- Scan errors show on the account's row.
- A store whose copies may continue with another account shows **Continues with …** on its row.
  The choice applies to every conversation imported from that store in this run, and the footer
  line then reads "Each chat continues with the account set for its source."
- Accounts that read the same store show **same history as …**, and their conversations are listed
  once.
- A store with more than 2,000 conversations is read newest first. The row says only the newest
  2,000 were read.

### Projects

Search by project name or folder. You can also paste a conversation ID, `claude --resume <id>`,
`codex resume <id>`, or a transcript path to jump to the project that holds it.

| View     | Shows                                                                  |
| -------- | ---------------------------------------------------------------------- |
| Recent   | Projects active in the last 30 days                                    |
| All      | Default. Projects older than 30 days appear under an **Older** divider |
| Archived | Includes archived conversations                                        |

Projects are sorted by most recent activity. Recommended projects are preselected: active in the
last 30 days and holding at least one conversation not yet in Synara. All others are listed
unselected.

Each project row shows one status:

- **New project**
- **Adds to** an existing Synara project
- **Already imported**
- **folder moved**, with a **Locate folder** button

The relink field is prefilled only when exactly one existing folder with the same name sits next to
a known project folder. Without a relink, the history imports with the original, missing folder.
Link a usable folder before resuming work in it.

Expanding a project lists its conversations 20 at a time (**Show N more conversations**). Selecting
a whole project imports every conversation it holds, including ones not loaded in the list; the
remaining pages are fetched at import time. Individual conversations can be unchecked.

Synara's own native copies of imported conversations are not listed as extra rows. The original
stays listed and is marked as imported.

### Running the import

The footer shows the selection count, the line "Folders stay where they are. Each chat continues
with the account it was found in.", **Cancel**, and **Import N projects**.

While running, the footer shows **Importing X of Y** and **Stop after current**. Up to four
conversations are copied at a time; stopping starts no new ones and lets those already copying
finish. The dialog cannot be dismissed mid-import. Afterwards, failures are listed and
**Retry failed (n)** retries only those. The list rescans after each batch.

## Import one chat

Open the command palette and choose **Import thread**. One field accepts:

- a session or thread ID
- `claude --resume <id>` or `claude -r <id>`
- `codex resume <id>`
- an absolute transcript path
- title text

An empty field lists recent conversations from Codex and Claude Code. One match shows a card:

- **Account**, with its store path, and **Continues with …** when another account can continue the
  copy.
- **Folder**, marked **subfolder**, **worktree**, or **outside the project** when it is not the
  project root.
- **Project**, chosen automatically. **Change** offers an existing Synara project whose folder
  contains the conversation.

Enter imports the conversation and opens the chat. An ID found in several accounts lists one row per
account. A moved folder offers **Locate folder** or **History only**. An already imported
conversation offers **Open chat**. The action works from any active project, including when no
project exists yet. You never need to pick an account.

Other agents (Cursor, Droid, OpenCode, Oh My Pi) keep the previous form behind an
**Other agents (…)** row on the same palette page. You pick an account and paste an ID. That form
creates the chat in the active project and resumes the provider session.

## First-run onboarding

A step after **Agents** appears when Codex or Claude Code is connected. Synara looks for projects in
the background. The step is skipped silently when nothing is found or the scan fails.

The step shows one tile per account with its conversation count and store path, and previews the
recommended projects. It offers:

- **Import N recent projects**. Progress shows in place. Failures are listed with **Retry** and do
  not block **Continue**.
- **Choose which**, which opens the Import projects dialog.
- **Not now**.

## Ledger and recovery

The importer checks native IDs already owned by Synara and saves durable import provenance.
Repeating an import returns completed copies that still exist, including archived conversations.
Deleting an imported conversation or its destination project makes the source available to import
again; the next import creates a new independent copy. An interrupted import reuses its copy and the
saved initial display page in the destination chosen for the first attempt. Pending imports cannot
accept new messages until the native copy, initial page, and runtime cleanup finish successfully.

Import does not submit a model turn, and a copied Codex goal is not automatically resumed.
Earlier Codex imports still use the native copies saved by those versions.

## Imported history

Native copies preserve provider conversation context independently of the messages displayed in
Synara. Import does not force compaction or replace native context with a summary. Initially, Codex
imports display up to ten recent turn summaries (the user message and final assistant reply), and
Claude imports display up to twenty recent text messages from the SDK-selected conversation chain.
Original timestamps are retained where available; older pages stay ordered before newer messages.

Choose **Load earlier messages** at the top of an imported transcript to read previous pages.
Ordinary Synara chats do not request imported history. If the server is temporarily busy, history
loading retries automatically with backoff and keeps messages already on screen. These pages are
read-only display history: loading them does not send a model turn, add messages to the live
session, or change its activity time. They do not expose actions that require a Synara message, such
as pinning or forking, and are not added to Synara's searchable message store. Reopening a chat
starts with its recent messages again; fetched pages are cached durably and reused on retry,
including after a server restart. Unfetched pages require the storage location of the account the copy
continues with, and the native copy, to remain available. Existing fully imported chats are unchanged.
Interrupted imports from before paginated history finish their original full transcript: the
already saved messages stay intact, and missing messages are read in bounded provider pages and
saved for retry before being appended. This compatibility recovery gathers the remaining display
history before completing, so unusually large legacy imports can still require more memory than new
imports.

Codex must support `thread/turns/list` with lightweight item views. Older incompatible CLI versions
are reported with an upgrade instruction instead of falling back to an unbounded full-history read.
Each display page is bounded to 1 MiB, below the transport envelope limit. A single oversized display
message or unavailable native history produces an explicit error; Synara never silently truncates
native context or treats a failed initial import as complete.

## Limits

- Cloud-only conversations are not supported.
- Historical tool activity, reasoning, plans, and attachments are not reconstructed as interactive
  UI items.
- Subagent transcripts are not listed as separate ordinary conversations.
- Active Codex turns must finish or be stopped before importing. Claude conversations need a settled
  assistant response without unfinished tool interactions; unsupported boundaries are reported
  individually.
