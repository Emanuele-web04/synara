# Swarms (Beta)

A swarm runs many independent tasks from one project chat, in parallel, on the provider
subscriptions you already use. Synara adds no model usage of its own: every worker is an ordinary
Synara thread on an account connected in Settings.

## Start one

1. In a project chat, type `/swarm` and the objective, for example
   `/swarm migrate every API route to v2`.
2. The agent inspects the project and proposes a plan. **No worker starts yet.**
3. Check the card, then choose **Approve** or **Dismiss**. Click the card to see every agent in the
   side panel.

You can say who does what, with any provider connected in Settings: `/swarm 24 agents on GPT-6 Luna
translate the docs, 10 on OpenCode write the tests, Claude checks`. The card shows one row per team
and model: the provider's icon, the job and how many agents it uses.

| In the plan        | Meaning                                                     | Default             | Limit |
| ------------------ | ----------------------------------------------------------- | ------------------- | ----- |
| Agents             | One per independent task, each with its own prompt          | -                   | 100   |
| Go first as a test | Agents sent first; the rest wait until all of them succeed  | 3 above 5 tasks     | 10    |
| At a time          | Agents working at the same time                             | 4                   | 8     |
| No new agents past | Usage percentage at which an account gets no new agent      | 80%                 | 100%  |
| Check every result | A model from a different provider checks each finished task | Chosen by the agent | -     |

The eight-worker limit is shared by all swarms on the computer. To change a plan, ask the agent for
a new one; it replaces the plan still waiting for approval. A chat runs one swarm at a time.

## While it runs

- In a Git project each worker gets its own worktree, seeded from the chat's checkout. Without Git,
  workers share the project folder.
- If the repository has a remote, Synara pushes each worker's branch when it names it, as it does for
  any new worktree thread. A 24-task swarm can therefore create 24 remote branches. Verifiers have no
  branch.
- The card shows how many agents of each team are done, failed or need you. The side panel lists every
  agent with its provider, what it is doing now and for how long. Select one for its latest steps and
  **Open chat**.
- Workers use the chat's access mode, or ask for approval when their model does not support it, so
  approvals still reach you. Agents that need you are at the top
  of the side panel; **Review** opens the chat to answer in.
- Workers cannot start, schedule or message other threads, here or on another computer.
- If a probe task fails, the swarm pauses and the agent explains why. Ask it to continue, stop, or
  propose a corrected plan. It cannot continue without a message from you.
- Choose **Stop** in the side panel, or ask the agent to stop, at any time. Queued tasks are
  cancelled, running workers are interrupted, and a resume scheduled after a usage limit is cancelled.
  Commands and subagents still running in the background end too. Finished work and worktrees stay. A
  stopped worker counts toward the limit until its chat is idle.
- A worker is done when it reports its result and its turn ends. Anything it left running in the
  background, such as a dev server, is stopped.
- Archiving the chat stops a running swarm. Deleting it also removes the plan and results.
- When every task has settled, the agent resumes in the chat with a summary. If the chat itself is
  waiting for its usage limit to reset, the summary follows after that. It does not merge
  branches or open pull requests unless you ask.

## Usage stop

The stop compares the fullest usage window an account reports with the approved percentage. Providers
are read at most every five minutes, and the stop gates **new** workers and verifiers only. Running ones finish, so
usage can end above the percentage. Other accounts keep working, and held tasks start again after
the window resets. A task waiting for its verifier does not take a worker's place.

Some providers do not report usage. The card names them, and the stop does not apply to them. If an
account that did report usage stops doing so, new workers on it wait.

## Verification

The agent can name up to four verifier models. Each task uses the first one with usage left from a
different provider than its worker. It works in a new worktree seeded from the worker's checkout. It
gets the task and the changes, not the worker's report. A rejected task counts as failed. A verifier
that ends without a verdict leaves the task completed and marked **Not verified**. Synara does not
start an automatic repair.

## Restarts

Plans, tasks and results are stored on the computer. After a restart Synara continues a running
swarm or finishes stopping one. An interrupted turn has one minute to recover before its task fails,
and a worker that has not started within ten minutes fails. A task whose chat was still being created
is tried once more, unless that chat already exists; then the task fails.

## Not available

- In Hubs and Mates, which have their own queue, and in chats outside a project
- From another computer's agent, or on a host running a version without swarms
- Attachments from the chat are not passed to workers
