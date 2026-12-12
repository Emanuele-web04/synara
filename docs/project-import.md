# Import projects and conversations

The importer reads local Codex, Claude Code and Devin history and can copy transcript files for seven more providers. There are three ways in:

- **Import projects from…** in the command palette lets you choose Claude Code, Codex, or all
  supported tools, then opens the Import projects dialog for many projects at once.
- **Import thread** in the command palette (keybinding `sidebar.importThread`) imports one chat.
- First-run onboarding offers an import step when Codex or Claude Code is connected.

Discovery reads local history stores on the machine running the Synara server. A browser connected
to a remote server sees that server's stores. Codex's configured home and `CODEX_SQLITE_HOME`, and
Claude Code's `CLAUDE_CONFIG_DIR`, are respected. Devin discovery uses the selected account's local
session database. Cloud-only conversations are not supported.

## What an import does

- A project links the existing folder. Nothing is moved, cloned, or created on disk.
- Codex and Claude Code conversations become independent provider-native copies. Devin import copies
  the visible transcript into a new Synara chat. The original conversation stays in its source store.
- By default the copy continues with the account (provider instance) whose history store it was
  found in. Another account can be chosen where one is possible (see below).
- Synara stores new Codex copies in its own server data. Imports and later turns use that copy
  without adding conversations to the source Codex history.
- Imported copies start in approval-required mode.
- Imports are idempotent. Importing the same conversation again returns the existing Synara chat.

Conversations from the same canonical folder are grouped into one Synara project.
Existing Synara projects keep their names, settings, and conversations. Equal names or Git remotes
alone do not make two folders the same project. Existing Git worktrees keep their task working
directories. Codex projects with multiple roots are listed as separate folders.

## Import a local transcript file

Use the account’s import folder for files. Synara never starts a provider to export its history.
Review the file before copying it to the server. An export can contain secrets even when the
importer skips those fields.

- **OpenCode** — use a [session export](https://opencode.ai/docs/cli/commands/) in JSON.
  Both the current message format and earlier message parts are supported. Use a session
  with one working directory, no pending revert and an intact project path.
- **Pi** — copy a [version 3 session file](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md)
  with its `.jsonl` extension. Only the branch ending at the last entry is imported. Include
  a model change or an assistant message that identifies the model.
- **Cursor, Antigravity, Grok Build, Oh My Pi and Factory Droid** — convert the chat to
  the Synara JSON format below. OpenCode and Pi also accept this format.

For native files Synara copies user and assistant text. It omits tool calls, attachments,
hidden reasoning and system messages. These imports are transcript copies and cannot resume
the original provider session.

1. Open **Import projects from… → From all supported tools**. Find the source account's
   folder in the source list. It is under the running server's data directory at
   `project-import/<provider>/<account>/` (for example, `project-import/opencode/opencode/`).
2. Put one UTF-8 file per conversation there. Use a stable name like `example-42.json` with
   1–128 letters, digits, underscores or hyphens before the extension. Keep it under 4 MiB.
   Include only text you want copied. Remove secrets and tool output. For Pi and Oh My Pi in
   the Synara format, include a `model` field with the configured model name alongside `title`.
3. Refresh, review the folder and account, then select the chats to copy. The folder in
   `cwd` must be an absolute path on the server. Timestamps are in UTC, oldest first.
   If a file cannot be read, the source shows the first skipped filename. Other valid chats
   remain available. Fix the file and refresh to try again.

```json
{
  "title": "Plan the release",
  "cwd": "/home/me/project",
  "messages": [
    { "role": "user", "text": "What changed?", "createdAt": "2026-09-16T12:00:00.000Z" },
    { "role": "assistant", "text": "We added search.", "createdAt": "2026-09-16T12:00:01.000Z" }
  ]
}
```

## Follow new messages

**Settings → Chats → Sync imported transcripts** starts off. When enabled, the server checks
previously imported local Devin chats and transcript files at startup and every five minutes.
Replace the same file atomically with an updated export from the same session. Keep the original
messages and timestamps intact. Synara does not refresh the source files for you. The server
adds only new messages when the entire saved conversation matches. Replying in Synara, rewriting the original or archiving a chat stops
updates to that chat. Turning the switch off keeps existing messages.

This is one-way. New chats and projects still need selection. Codex and Claude Code copies
keep their independent provider sessions. No provider is started by a sync pass. Devin
documents [local session history](https://docs.devin.ai/cli/essential-commands), but the
SQLite layout is a compatibility assumption. Cloud-only Devin chats are unavailable here.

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
- **Devin:** only enabled accounts that share the source history store. When you send the first new
  message in the imported chat, Devin starts a fresh provider session without the original session's
  native context.

The original conversation never moves and is never resumed. Credentials are not read or copied. The
native copy is bound to the chosen account before it moves, so it stays hidden from discovery in
either store, and a retry finishes an interrupted move instead of making a second copy. An
interrupted import always finishes with the account its first attempt chose, even when the retry
names another one. Onboarding always uses the default.

## Import projects dialog

Scanning starts when the dialog opens. **Refresh** rescans.

### Accounts

The left rail lists one row per supported account, with its history store path (shown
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

While running, the footer shows **Importing X of Y** and **Stop after current**. The dialog cannot
be dismissed mid-import. Afterwards, failures are listed and **Retry failed (n)** retries only those.
The list rescans after each batch.

## Import one chat

Open the command palette and choose **Import thread**. One field accepts:

- a session or thread ID
- `claude --resume <id>` or `claude -r <id>`
- `codex resume <id>`
- an absolute transcript path
- title text

An empty field lists recent conversations from supported accounts. One match shows a card:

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
Synara. Devin displays the original's visible user and assistant text in the new Synara chat. Initially, Codex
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
Codex and Claude Code display pages are bounded to 1 MiB, below the transport envelope limit. A
single oversized display message or unavailable native history produces an explicit error. Devin
loads the visible transcript in one read.

## Limits

- Cloud-only conversations are not supported.
- Historical tool activity, reasoning, plans, and attachments are not reconstructed as interactive
  UI items.
- Subagent transcripts are not listed as separate ordinary conversations.
- Active Codex turns must finish or be stopped before importing. Claude conversations need a settled
  assistant response without unfinished tool interactions; unsupported boundaries are reported
  individually.
