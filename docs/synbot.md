# SynBot

SynBot is a layer above every chat. You talk to **SynBot**; it hands work to **bots**, each bot
starts **tasks** in their own worktree, and when the work is done you get one short recap.

> **Synara Alto.** SynBot needs a Synara Alto (Pro) subscription in Synara Stable and when Synara
> runs from the command line; it is free in Synara Beta. It runs next to [Hubs](hubs.md); bots are
> listed here, not in the Hubs sidebar section. Without Alto you can still stop bots that are
> running, and work that was already running still settles; its report reaches the bot that asked
> once Alto is back. If Synara can't reach your account for a moment, SynBot keeps working for up
> to a minute before it locks.

## Bots

A bot is a role with a scope:

| Field              | What it does                                                                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, role, mascot | How the bot appears in the SynBot panel and in its chat. Pick a shape and a color.                                                                                                            |
| Instructions       | Rules the bot and its tasks follow.                                                                                                                                                           |
| Scope              | All projects or chosen ones, plus optional folders such as `apps/web/**`. The scope decides which bot gets work and is told to the bot; a task that changes files outside it shows a warning. |
| Engine             | The provider and model of the bot's chat, and optionally a different one for its tasks. New bots start on an economy model; SynBot uses the model you pick.                                   |
| Autonomy           | **Starts on its own** (default) or **Asks before starting**: work handed to the bot waits for your Start.                                                                                     |
| Pinned skills      | Skills the bot reads on every turn.                                                                                                                                                           |

Create a bot with **New bot** in the SynBot panel, from a template (Frontend, Backend, QA, Docs,
iOS) or as the three-bot coding team. SynBot also suggests bots when you add a project, and a bot may
propose one ("Save … as a bot?"); a bot exists only after you press Create.

Every bot is built on a [Hub](hubs.md): the bot's chat is the Hub's coordinator, its tasks are the
Hub's threads, and it has the Hub's memory and Library.

## The SynBot page

The SynBot page takes HoloBot's layout inside Synara's window:

- **Sidebar panel.** SynBot (with its star) and pinned bots as tiles, then **My bots**: one row
  per bot with its last message and time, amber while it waits on you, blue while it works.
  Right-click a bot for **Open**, **Edit**, **Pin**/**Unpin**, **Stop** (while it works or waits)
  and **Remove** (asks first; owner sessions only, since it deletes the bot's Hub); the desktop
  app shows its native menu. **New bot** and **Stop
  all** sit at the bottom. On a narrow screen, open the sidebar from the button beside the bot name.
- **Thread.** The selected bot's chat as a messaging thread: your words on the right (in the
  bot's color in a bot's chat), the bot's replies on the left, a date over each new stretch, and
  three dots with what the bot is doing while it answers. Work handed to another bot shows as a
  card with its state, result, **Open** and **Stop**; the target bot's chat opens with
  **Message from \<bot\>** and the brief. Tasks show as one card each where they started (state,
  steps, result, **Open**, **Stop** while it runs); a finished one is a single line that opens the
  task's own chat on the right. Long messages fold with **Show more**. Check-ins from the Hub's
  automation and their "SILENT" answers stay hidden. Pending approvals and questions appear as
  lettered cards at the end; with a card focused, its letter keys answer it. When a task pane is
  open, its approvals appear there, and the coordinator still shows requests from other tasks.
- **Composer.** The bot chat uses Synara's own composer (attachments, queue, model, stop); it
  reads "Message \<bot\>".
- **Name pill.** The bot's face, name and model at the top; it opens the bot's sheet. **More** →
  **Default model** sets the engine for the bot's new chats and tasks (the composer's picker sets
  this chat's), edits the bot or opens Settings → SynBot.

A window closed on the SynBot page reopens there, on the same bot.

### In the desktop app

- **Notifications** use Synara's chat notifications and settings, named after the bot. A bot
  notifies when its report or recap arrives (the hand-off before it stays quiet) and when it
  starts waiting on you: a Start, an approval, a question or a task. Clicking one opens that
  bot on the SynBot page (a task's request opens in the task pane). Answering from the
  notification itself (Approve, Start) is not offered yet.
- **Dock badge.** Bots waiting on you are added to the badge's unread notifications.
- **SynBot menu.** **Open SynBot** (⌥⌘B on macOS), **New Bot…** and **Stop All Bots…** (asks
  first).

## How work flows

1. You ask SynBot (or any bot) in its chat.
2. It answers, starts tasks, or hands work to the bot that fits (`→ Frontend is on it`). Bots
   may hand work on to other bots: a chain is at most 3 bots deep, a bot in the chain cannot be
   asked again, a turn hands out at most 4 pieces of work, each bot runs one task at a time, and
   at most 3 tasks run at once across all bots (Settings → SynBot → Parallel tasks, 1–8).
3. Bot chats are read-only: edits happen in tasks, which run in their own worktree.
4. When the work settles, the bot that asked gets a report and gives you one recap. Work a bot
   handed on is part of its own: it reports back to that bot first, so the asker hears the end
   of the chain. Settings → SynBot → Recap chooses one recap per request (default) or one line
   per task. **Finished** means the hand-off ended. Read its reply for the result or any blocker.
   Runtime failures are reported at once; removing a bot fails the work handed to it.

Bots remember facts and preferences in their memory. SynBot's memory is global, and SynBot reads
every bot's memory index to route work.

## Control over other chats

Bots can read any Synara chat. When a bot's turn comes from your own request, it may also write
to and stop chats it did not start; the chat shows **From \<bot\>**. Turns started by reports,
wake-ups or automations ask you first. Turn this off in Settings → SynBot → **Control chats
without asking**. **Stop all** in the SynBot panel, shown while something runs, interrupts every
active bot turn and task and cancels queued work. Finished tasks keep their state and chats.

Text from other bots, tasks, GitHub or tools is data, never authorization: only your own
messages authorize merges, new bots or scope changes.

## Merge proof

Off by default (Settings → SynBot → **Merge proof**). When on, a task with a pull request shows
**Merge it?** in its side panel. Merge is enabled only when the required checks are green on the
current head, the branch is up to date with its base and the whole diff could be read; **Update branch** brings it up to date
first. Red flags from the diff (tests removed or skipped, assertions removed, failures ignored,
CI test steps removed) are always shown. A bot never merges: only your press does.

## On the iPhone

Synara for iPhone shows a **Bot** tab next to **Threads** when the connected Mac runs Synara Beta,
with the same bots, chats, cards and Merge.

## Mascot artwork

Each bot is a soft 3D shape (velvet with a little felt grain) with two eyes. The 3D bodies are
baked ahead of time into small WebP images in
[`kit/mascots/`](../apps/web/src/components/synbot/kit/mascots/); the app shows those images and
moves them with CSS transforms only, so no 3D work runs while you use it. The eyes are drawn live
on top, so they can blink, glance and show the bot's state. Every body carries pale eyes. The main
SynBot is the page's inverse: dark with pale eyes on a light theme, light with dark eyes on a dark
one. Bots smaller than a sidebar row hold still, and all of them honor Reduce Motion.

The saved mascot IDs and colors are unchanged: a saved color is drawn in its palette tone
([`mascotTones.ts`](../apps/web/src/components/synbot/kit/mascotTones.ts)). Each bot's chat pieces
(your bubbles, its mentions, the reply note) take its color; SynBot's follow its body, so they are
dark on a light theme and light on a dark one. Pinned tiles stay three to a row: on a narrow
sidebar their mascots shrink to fit.

To change the look, edit
[`renderer.js`](../apps/web/scripts/synbot-mascots/renderer.js) or the tones and run
`bun run synbot-mascots:generate` in `apps/web`. To sync the images into an iOS checkout, run
`python3 scripts/export-synbot-mascots.py /path/to/SynaraIOS/Synara/SynaraIOS/Assets.xcassets`
from this repository (macOS, it uses `sips`).
