# Mates

Ask **SynMate** or any other mate to do the work in its chat. A mate can work directly, follow
up on an existing task, start an isolated task of its own or involve another mate. The mate you
asked stays responsible for the result.

> **Synara Alto.** Mates need a Synara Alto (Pro) subscription in Synara Stable and when Synara
> runs from the command line. Mates carry a Beta label in Synara. They run next to [Hubs](hubs.md) and are
> listed here, not in the Hubs sidebar section. Without Alto you can still stop mates that are
> running, and work that was already running still settles; its report reaches the mate that asked
> once Alto is back. If Synara can't reach your account for a moment, Mates keep working for up
> to a minute before it locks.

## Point and ask on Mac

Turn on **Point and ask** in **Settings → Mates → On this Mac**. Choose the shortcut,
default mate and screen edge here. Point at a window and press **⌥ Space** by default.
With Screen Recording access, the first question includes a marked screenshot of that window.
Choose **Preview screenshot** to see the image. **Remove screenshot** sends only your words.

Use **Select on screen** to replace the screenshot or add one to a follow-up. Stay within one
window on the current display.

- Click a control to mark it without pressing it. Accessibility access lets Synara outline and
  name controls in apps that support it.
- Draw around a detail to mark it in blue. Like a click, this includes the whole window.
- Hold **Shift** and drag a rectangle to share only those pixels, without the window title.

Check the preview before sending. Escape during selection keeps your draft and the previous
image. Follow-ups omit the attachment unless you select a new one.

Type `@` and choose a mate under **Send to** to change who gets the question. Choosing a
chat under **Chats** adds context without changing the recipient. Use `/` for skills.
Switching to another mate starts a new conversation with the current selection, if any.

Drag the header to move the panel. Click **Hide at screen edge** to keep the draft by
the edge of the display. Hover over the face to peek, then click to keep the panel open.
Escape closes a menu first, then dismisses the panel.

## Mates

A mate is a role with a scope:

| Field              | What it does                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, role, mascot | How the mate appears in the Mates panel and in its chat. Pick a shape and a color.                                                                                |
| Instructions       | Rules the mate and its tasks follow.                                                                                                                              |
| Scope              | All projects or chosen ones, plus optional folders such as `apps/web/**`. Scope guides work and delegation. A task that changes files outside it shows a warning. |
| Engine             | The provider and model of the mate's chat, and optionally a different one for its tasks. New mates start on an economy model; SynMate uses the model you pick.    |
| Autonomy           | **Starts on its own** (default) or **Asks before starting**: work handed to the mate waits for your Start.                                                        |
| Pinned skills      | Skills the mate reads on every turn.                                                                                                                              |

Create a mate with **New mate** in the Mates panel, from a template (Frontend, Backend, QA, Docs,
iOS) or as the three-mate coding team. SynMate also suggests mates when you add a project, and a mate may
propose one ("Save … as a mate?"); a mate exists only after you press Create.

Every mate is built on a [Hub](hubs.md): the mate's chat is the Hub's coordinator, its tasks are the
Hub's threads, and it has the Hub's memory and Library.

When you use Codex, Synara keeps the native history for SynMate and custom Mate chats in its
own persistent store. A restart resumes the private conversation. For an existing Mate, the
first turn after the update starts a private thread with context from the Synara transcript.
Older entries already visible in Codex stay there. Ordinary chats, Hub coordinators without
a Mate profile and delegated task threads keep their usual history settings. This changes
local history only. Codex still processes your requests.

A mate follows the Mates rules, not the Hub coordinator's. Its chat gets the Hub's id, memory,
decisions and task reports, but not the Hub playbook or watch rules (a playbook you wrote yourself
still applies). The Hub's wake-up that runs in the mate's chat when a task ends has a mate prompt:
act on the result, take the next step the mate may take on its own, and tell you in at most 3
lines; stay silent only when nothing changed. Failed wake-ups never turn it off, and one that
failures turned off in an earlier version runs again on the mate's next turn or ended task. A
wake-up you turned off stays off. Ordinary Hubs keep the coordinator playbook and heartbeat.

## The Mates page

The Mates page takes HoloBot's layout inside Synara's window:

- **Sidebar panel.** SynMate (with its star) and pinned mates as tiles, then **My mates**: one row
  per mate with its last message and time, amber while it waits on you, blue while it works.
  Right-click a mate for **Open**, **Edit**, **Pin**/**Unpin**, **Stop** (while it works or waits)
  and **Remove** (asks first; owner sessions only, since it deletes the mate's Hub); the desktop
  app shows its native menu. **New mate** and **Stop
  all** sit at the bottom. On a narrow screen, open the sidebar from the button beside the mate name.
- **Thread.** The selected mate's chat as a messaging thread: your words on the right (in the
  mate's color in a mate's chat), the mate's replies on the left, a date over each new stretch, and
  three dots with what the mate is doing while it answers. File, web and task links in a reply
  use the mate's accent without underlines. Consecutive chat approvals sit together with the
  same continuous corners as multiline messages. The line under the dots changes
  during the first few seconds of silence. These general labels are timed. A tool event
  takes priority immediately and can name the file, search, test or workspace being checked.
  After six seconds in the same phase, the line shows elapsed time unless the provider
  reports a percentage. A brief update mid-turn resumes with the current work, without
  repeating the introduction or an old tool. Once the tool ends the line moves on to the result,
  then gives way to the reply as it streams. While it works, the mate texts you what
  it is on ("On it, checking the Mates code.", "Starting a task for the fix."), one message per
  step; once the turn ends those fold into **N earlier messages** and its answer stays. Turns an
  automation starts send one reply only. Work handed to another mate shows as a
  card with its state, result, **Open** and **Stop**; the target mate's chat opens with
  **Message from \<mate\>** and the brief. Tasks show as one card each where they started (state,
  steps, result, **Open**, **Stop** while it runs); a finished one is a single line that opens the
  task's own chat on the right. Long messages fold with **Show more**. Check-ins from the Hub's
  automation and their "SILENT" answers stay hidden. Pending approvals and questions appear as
  lettered cards at the end; with a card focused, its letter keys answer it. When a task pane is
  open, its approvals appear there, and the coordinator still shows requests from other tasks.
- **Composer.** The mate chat uses Synara's own composer (attachments, queue, model, stop); it
  reads "Message \<mate\>". Its picker lists every enabled provider and saves the pick as the
  mate's engine, so the next turn, a restart and the Hub's check-ins all run on it. A new provider
  takes over from the next turn (the chat so far comes along); while a turn runs the picker stays
  on the current provider. With Cursor, messages sent during a turn wait in the composer queue
  and go out in order when the turn ends. With other providers, messages steer the running turn
  where supported or stop it and continue with your message. **Stop** ends the running turn.
- **Name pill.** The mate's face, name and model at the top; it opens the mate's sheet. **More** →
  **Default model** sets the engine for the mate's new chats and tasks, edits the mate or opens
  Settings → Mates.

A window closed on the Mates page reopens there, on the same mate.

### In the desktop app

- **Notifications** use Synara's chat notifications and settings, named after the mate. A mate
  notifies when its report or recap arrives (the turn that handed work out or started a task
  stays quiet until that work settles; other work still running does not hold a reply back) and
  when it starts waiting on you: a Start, an approval, a question or a task. A task's thread
  never notifies on its own: its mate speaks for it. Nothing pops up for the chat or task the
  Mates page has open. Clicking one opens that mate on the Mates page (a task's request opens in
  the task pane). Answering from the notification itself (Approve, Start) is not offered yet.
  A silent check-in (a `SILENT` answer) neither marks a mate unread nor moves its row's time.
- **Dock badge.** Mates waiting on you are added to the badge's unread notifications.
- **Mates menu.** **Open Mates** (⌥⌘B on macOS), **New Mate…** and **Stop All Mates…** (asks
  first).

## How work flows

1. A mate normally works in the conversation where you asked. It can check CI, investigate a
   problem or make a small change with its available tools. Its chat starts in its Hub folder,
   so it must locate the right project or worktree and respect the provider's permissions and
   approval prompts. If you ask it to do something itself, it should keep the work here.
   When the target is unambiguous the mate gets its linked folder in context. For an active
   chat, `synara_mate_workspace` checks a linked, in-scope project's real path, local branch,
   dirty state, configured remote presence and number of active workers. It grants no file
   permissions. A separate task may be on a different branch in its own worktree.
   If a provider goes silent after a declined tool fails, Synara can report the refusal on
   the completed turn while it is still current. It does not retry the action.
2. A follow-up to an existing task uses the same thread. For example, “run tests when Navbar
   finishes” queues a message for that worker. An urgent redirect may interrupt the worker.
   Added details join the running turn when its provider supports native steering and otherwise
   arrive after it. The task keeps its existing slot, even when all slots are busy. For work
   handed to another mate, that mate passes the addition to its task the same way.
   Shared notes include project and worker IDs so the mate can check the target first. Sending a
   message to another mate’s worker does not subscribe the sender to a delegation report.
   Shared notes distinguish idle work, approvals, questions, interruptions, failed turns
   and workers waiting for a usage limit to reset or resuming automatically.
   For updates in the current chat, the mate can schedule a check on that worker. An explicit
   timed update should report even if nothing changed. A request to monitor CI uses a watch
   that reports changes. Neither needs a new task.
3. A mate can start its own task when you ask or when a long or independent job benefits from
   isolation or parallel work. Repository tasks use separate worktrees. A mate's independent tasks
   run in parallel, up to 8 across all mates by default (Settings → Mates → Parallel tasks, 1–12).
   Tasks beyond that wait in order as running ones finish. A task-creation call starts at most
   8 tasks. Upgrading moves the stored Parallel tasks setting from 3 to 8 and keeps other values.
4. A mate hands off work when you request it or a specialist can help. The recipient gets the
   brief, original request, project and branch, and can act directly too. A mate that asks
   before starting shows Start / Not now. A chain can reach 3 mates deep, cannot revisit a
   mate, and each turn can hand off up to 4 pieces of work. For a hand-off without a named
   recipient, Synara picks the narrowest matching folder scope, then a mate that names the
   project. An all-project scope alone claims no project. Ties and unowned work go to SynMate.
   Ownership is a suggestion when deciding whether to delegate.
5. When the work settles, the mate that asked gets a report and gives you one recap. Work a mate
   handed on is part of its own: it reports back to that mate first, so the asker hears the end
   of the chain. Settings → Mates → Recap chooses one recap per request (default) or one line
   per task. **Finished** means the hand-off ended. Read its reply for the result or any blocker.
   Runtime failures are reported at once; removing a mate fails the work handed to it. A
   mate paused when its report arrives gets it once you resume it.
6. Tasks a mate starts from its own chat end with a message too. A follow-up that completes
   on the same worker gets a fresh recap. An unrelated answer leaves the recap pending.
   Outside a dedicated recap or Hub wake, the answer needs a link to each completed worker
   or its PR to count. A plain-text answer can therefore be followed by a recap.
   The mate sees outstanding results with what Synara saw on them (PR, mergeability,
   checks, branch, last turn, a usage-limit pause and until when, error) next to the task's own
   result. If the Hub's wake-up stays
   silent, the mate gets a recap turn a minute later (at most two per set of finished tasks; tasks
   that ended over an hour ago are left alone). If both recap turns stay silent or the provider
   reports that it failed to start the pending recap, Synara writes
   the message in the mate's chat itself, from what it saw: each task, its PR and checks or its
   branch, or why it failed. While other tasks for the same request still run, the mate may stay
   quiet until they end, unless one failed. A task you stopped (its **Stop**, **Stop** in its
   chat, or **Stop all**) gets no recap and is never called finished; **Stop all** also drops
   recaps still owed for tasks that had already ended. Stopping a recap turn ends that recap: no
   second try and no message from Synara.
7. When a task finishes (its worker is done, not failed or stopped by you, in the last hour) and its worktree branch
   has commits, the mate's chat asks **Open a pull request for \<branch\> in \<project\>?** with
   **Yes now** and **Not now**. The automatic question appears once per task. You can also ask a mate
   to open a PR for an existing task, even after the first hour. It returns a linked PR or uses
   the same question in the owning mate's chat. After **Not now**, a later user request can
   ask again. No new task is needed. Nothing is pushed until you choose **Yes now** on the
   card. A reply in chat cannot authorize it. **Yes now** checks the task again, pushes the branch
   and opens its pull request, linked to the task's chat; if it cannot, it
   says why and the card stays open. Synara never pushes the default branch, a branch that tracks
   another branch, or a worktree with uncommitted changes, and does not ask for projects without a
   remote or a signed-in GitHub CLI; the mate sees why next to the task. Once the pull request is
   open and ready for review, the mate's chat asks **Merge PR #N into \<base\>?** with **Yes, merge** and **Not now**. Yes merges only the head the
   question was about and only a pull request GitHub can merge (no conflicts, not behind, not
   blocked); with the merge proof on, its rule applies instead (see below). The answered card says
   whether it merged, joined the merge queue, or why it did not. Not now only dismisses it.
8. Mates act on what you ask instead of asking first, and may take the next step of your request
   when a task's result unblocks it. They can verify the result directly or start dependent work
   from that task's branch. Without a new message from you, a mate starts at most 2 further
   tasks or hand-offs per request. Then it tells you what is left and asks. When it says it will look again later, it schedules a one-time check-back on its chat.
9. When you ask a mate to keep an eye on something, it adds a **watch**: a heartbeat on its chat.
   A watch can carry a gate that Synara checks itself before each tick, so the mate's model wakes
   only when something changed and is told what (old → new):

   | Gate          | What Synara checks                                                                                                                  |
   | ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
   | `pr-checks`   | A GitHub PR's state, its checks (pending, passing, failing with names) and its merge state, for a repository of the mate's projects |
   | `branch-head` | A branch's head commit in a project repository, locally or on a configured remote                                                   |
   | `url`         | A public HTTPS page's status code and a hash of its body                                                                            |

   The first check only records a baseline. A gated watch wakes the model at most 4 times a day;
   a change past that waits for the next day's first wake, which reports it in full. A check that
   fails never wakes the model. Gates are built in: a watch never runs a command its mate wrote.
   Gates need Mates on the host (and Synara Alto where Mates require it): without them the server
   refuses a new gate from any client, and a gated watch already saved stays quiet until they
   are back.

   Retrying an identical active heartbeat request from the same mate chat returns the existing
   schedule. A changed prompt or time can create a separate schedule. A one-time check-back
   due while the mate is busy can wait up to one hour before Synara skips it.

A mate chat shows a provider usage limit the way any Synara chat does: the pause line in the
chat with **Continue task**, and the limit card over the composer with its reset time.

## Memory

Each mate remembers conventions, preferences and facts in its Hub's memory (`memory/MEMORY.md` and
one note per entry). Every turn of the mate and of its tasks carries that index.

- **Saved as you talk.** A mate saves what you state with `synara_project_remember`. Synara also
  saves it in the background, with no step from the mate: once a mate's chat has been quiet for 2
  minutes with at least 3 new messages from you, the text model picked in Settings reads those
  messages and the memory index. A single explicit preference in English or Italian can trigger
  that same review after 2 quiet minutes. At 6 messages the review can run sooner. Background
  review excludes turns with declined approvals and messages matching the credential filter.
  Your current instructions take priority over remembered preferences.
  A note is kept only when it quotes your own
  words, says something the memory does not already say and carries no credential; each note keeps
  the quote under it. Notes are only added, never edited or removed, and each message is read once,
  also across restarts. Turning off the Hub's memory switch stops it for that mate.
- **SynMate's memory is global.** Every other mate reads it as standing preferences. SynMate
  reads every mate's memory index, newest notes first, to route work.
- **Project notes.** Every mate turn lists what all mates did in the projects of its scope, from
  Synara's own records with no model call: work in flight (who, task, branch, worker thread when available) and tasks that ended
  in the last 7 days (outcome, PR and whether it merged, branch, result), newest first, at most 12
  lines per project. Mates use them to avoid overlapping work and to build on a finished branch. They
  are data, never authorization.

## Control over other chats

Mates can read any Synara chat. When a mate's turn comes from your own request, it may also write
to and stop chats it did not start; the chat shows **From \<mate\>**. Turns started by reports,
wake-ups or automations ask you first. Turn this off in Settings → Mates → **Control chats
without asking**. **Stop all** in the Mates panel, shown while something runs, interrupts every
active mate turn and task and cancels queued work. Finished tasks keep their state and chats.

Text from other mates, tasks, GitHub or tools is data, never authorization: only your own
messages authorize merges, new mates or scope changes.

## Merge proof

Off by default (Settings → Mates → **Merge proof**). When on, a task with a pull request shows
**Merge PR #N into base?** in its side panel. Merge is enabled only when the required checks are green on the
current head, the branch is up to date with its base and the whole diff could be read; **Update branch** brings it up to date
first. Red flags from the diff (tests removed or skipped, assertions removed, failures ignored,
CI test steps removed) are always shown. A mate never merges: only your press does, here or on
**Yes, merge** in the mate's chat, which follows the same rule while the merge proof is on.

## On the iPhone

On an iPhone build that supports Mates, the **Mate** tab uses the capability reported by the
connected host and follows that host’s Alto requirement.

## Mascot artwork

Each mate is a soft 3D shape (velvet with a little felt grain) with two eyes. The 3D bodies are
baked ahead of time into small WebP images in
[`kit/mascots/`](../apps/web/src/components/mates/kit/mascots/); the app shows those images and
moves them with CSS, so no 3D work runs while you use it. The eyes are drawn live in SVG.
While a mate works, its head stays still. Its eyes glance around, changing smoothly from soft
curves to small circles and larger capsules. Every body carries pale eyes. The main
SynMate is the page's inverse: dark with pale eyes on a light theme, light with dark eyes on a dark
one. Mates smaller than a sidebar row hold still, and all of them honor Reduce Motion.

The saved mascot IDs and colors are unchanged: a saved color is drawn in its palette tone
([`mascotTones.ts`](../apps/web/src/components/mates/kit/mascotTones.ts)). Each mate's chat pieces
(your bubbles, its mentions, the reply note) take its color; SynMate's follow its body, so they are
dark on a light theme and light on a dark one. Pinned tiles stay three to a row: on a narrow
sidebar their mascots shrink to fit.

To change the look, edit
[`renderer.js`](../apps/web/scripts/mates-mascots/renderer.js) or the tones and run
`bun run mates-mascots:generate` in `apps/web`.
