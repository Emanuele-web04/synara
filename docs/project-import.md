# Import projects and conversations

Open **Import projects from… → From all supported tools** in the command palette. Recent
projects with new conversations are preselected. Choose **Import & sync** to bring them in
and follow new messages. Expand a project to change the selection, or use **Import thread**
(`sidebar.importThread`) for one chat. First-run onboarding also offers project import.

Discovery reads local stores on the machine running the Synara server, using each enabled
account's configured paths. For a remote server, those are the remote machine's files.
You don't need to export conversations, convert files or start a provider to sync. Cloud-only
history is unavailable. To send a new message you need a working provider and account.

## What an import does

- **Import & sync** copies visible user and assistant text. When you first reply, Synara starts a
  fresh provider session with bounded transcript context. Hidden reasoning, tools, attachments
  and the original provider session state do not transfer.
- The regular **Import** action makes a one-time copy. Codex and Claude Code use independent
  native copies for this action. Other providers use the same transcript path without sync.
- Existing folders stay in place. If a Cursor or Antigravity record has no absolute workspace
  path, Synara identifies it in the preview and creates an empty workspace for that account
  under the server's data directory. It never guesses a filesystem path from a chat title.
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

## Local history sources

These are the supported local layouts. CLI storage formats can change independently of the
documented session commands. Unreadable or unsupported records can be skipped or fail individually.

| Provider                                                                                                          | History used for sync                                                                           |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [Codex](https://developers.openai.com/codex/app-server)                                                           | Thread index and managed rollout under the configured Codex home. Respects `CODEX_SQLITE_HOME`. |
| [Claude Code](https://code.claude.com/docs/en/how-claude-code-works)                                              | SDK-selected message chain under `CLAUDE_CONFIG_DIR` or `~/.claude`.                            |
| [Cursor](https://cursor.com/docs/cli/reference/parameters)                                                        | Local project `agent-transcripts` JSONL files, including nested chat directories.               |
| [Antigravity](https://antigravity.google/docs/hooks/)                                                             | Completed user requests and model responses from CLI brain transcript logs.                     |
| [Grok Build](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-shell/src/session/export.rs) | Local session summaries and text chunks in `updates.jsonl`.                                     |
| [Factory Droid](https://docs.factory.com/harness/hooks)                                                           | Factory session JSONL logs.                                                                     |
| [OpenCode](https://opencode.ai/docs/cli/commands/)                                                                | Local SQLite database, including the message and part tables.                                   |
| [Pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md)                 | Version 3 JSONL in a project subdirectory or a custom session directory, including forks.       |
| [Oh My Pi](https://github.com/can1357/oh-my-pi/blob/main/docs/session-switching-and-recent-listing.md)            | Local sessions with model information, respecting the active branch for background results.     |
| [Devin](https://docs.devin.ai/cli/essential-commands)                                                             | Main chain in the local CLI session database.                                                   |

### Optional staged files

For compatibility the seven providers other than Codex, Claude Code and Devin also read
`project-import/<provider>/<account>/` under the server's data directory. Existing OpenCode
session exports and Pi v3 files are supported. The following JSON format works for all seven.
Use a stable filename like `example-42.json`, under 4 MiB, with an absolute server folder and
ordered UTC timestamps. Include a configured `model` for Pi and Oh My Pi. Review files for
secrets before copying. To update a staged file, replace it atomically with the same history
and new messages at the end.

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

Sync is one-way and limited to the chats you select. **Import & sync** turns on
**Settings → Chats → Sync imported transcripts**. The server checks at startup and every
five minutes. It appends messages only when the saved transcript still matches the beginning
of the source. A rewritten or truncated source cannot overwrite the copy. Replying in Synara
stops updates. Archiving pauses them until you restore the chat. Turning the setting off pauses
sync and keeps the messages. If OpenCode marks a reply as in progress, Synara waits for
the reply to finish before importing it.

New conversations still need selection. Repeating an import returns the existing chat and
does not change its original import mode. Neither importing nor syncing sends a model turn.

## Continuing with another account

The account a copy continues with can differ from the account it was found in:

- **Claude Code:** any enabled Claude Code account. For a one-time import, the copy is made inside the store that holds
  the original, then moved (with any folder named after the copy) into the chosen account's store
  under the same project folder name, keeping its session ID. A rename is used on the same file
  system; otherwise the copy is written, flushed and verified before it leaves the source store.
- **Codex:** only enabled accounts that read the same history store (the same base `CODEX_HOME`).
  The selected account supplies the Codex settings and authentication. The copy and its
  continuation stay in Synara's storage. Other Codex accounts are refused with an error naming
  both stores.
- **Other providers:** enabled accounts sharing the same history store. Transcript copies start
  fresh sessions on the first reply.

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

Projects are sorted by most recent activity. Synara preselects projects active in the last
30 days with at least one unarchived conversation still to import from an enabled account.
You can select archived conversations in the **Archived** view.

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

The footer shows the selection count and offers **Cancel**, a one-time import and **Import & sync**.

While running, the footer shows **Importing X of Y** and **Stop after current**. The dialog cannot
be dismissed mid-import. Afterwards, **Retry failed (n)** retries just the failed conversations.
If you stop a retry, the remaining failures stay on the list. If a project cannot be fully listed,
refresh and reselect it to retry the whole project.
The list rescans after each batch.

## Import one chat

Open the command palette and choose **Import thread**. One field accepts:

- a session or thread ID
- `claude --resume <id>` or `claude -r <id>`
- `codex resume <id>` or `opencode --session <id>`
- `cursor-agent --resume <id>`, `agy --conversation <id>` or `droid resume <id>`
- `devin --resume <id>`, `grok --resume <id>`, `pi --session <id>` or `omp --resume <id>`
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

A step after **Agents** appears when a supported agent is connected. Synara looks for projects in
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
Synara. Devin displays the original's visible user and assistant text in the new Synara chat. For one-time native copies, Codex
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
- The direct JSONL readers and both SQLite readers limit each conversation to 32 MiB.
  OpenCode allows up to 10,000 messages or legacy text parts and Devin allows up to
  100,000 message nodes. Oversized transcripts fail instead of importing a partial chat.
- Historical tool activity, reasoning, plans, and attachments are not reconstructed as interactive
  UI items.
- Subagent transcripts are not listed as separate ordinary conversations.
- Active Codex turns must finish or be stopped before importing. Claude conversations need a settled
  assistant response without unfinished tool interactions; unsupported boundaries are reported
  individually.
