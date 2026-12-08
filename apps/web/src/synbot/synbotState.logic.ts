// FILE: synbotState.logic.ts
// Purpose: Pure SynBot client state: applies `bots.*` stream events to a snapshot and derives
//          what the page shows (sidebar order, attention counts, a bot's tasks and delegations).
// Layer: Web domain logic (no React, no I/O)
// Exports: SynbotData, EMPTY_SYNBOT_DATA, applyBotStreamEvent, reactionKey, orderedBots, botNeedsYou,
//          synbotNeedsYouCount, synbotHasStoppableWork, synbotRunningCount, sidebarRowLine,
//          SidebarRowLine, sidebarRowMark, tasksForBot,
//          delegationById, botById, selectedBot, botByThreadId, ruleBotForThread,
//          offersBotRule, altoGrantRetry

import type {
  Bot,
  BotDelegation,
  BotSettings,
  BotStreamEvent,
  BotsSnapshot,
  HubWorkItem,
  ProjectId,
} from "@synara/contracts";
import {
  BOT_DELEGATION_TERMINAL_STATES,
  BOT_RULE_PROVIDERS,
  DEFAULT_BOT_SETTINGS,
} from "@synara/contracts";

export interface SynbotTask {
  readonly botId: ProjectId;
  readonly task: HubWorkItem;
}

export interface SynbotData {
  readonly bots: readonly Bot[];
  readonly settings: BotSettings;
  readonly delegations: readonly BotDelegation[];
  readonly tasks: readonly SynbotTask[];
  /** The user's emoji per message, by `reactionKey`. */
  readonly reactions: Readonly<Record<string, readonly string[]>>;
  /**
   * The host keeps reactions and read marks (`bots.react`, `bots.markRead`). A host that
   * predates them sends no `reactions` in its snapshot, and the client never calls them there.
   */
  readonly messageState: boolean;
}

export const EMPTY_SYNBOT_DATA: SynbotData = {
  bots: [],
  settings: DEFAULT_BOT_SETTINGS,
  delegations: [],
  tasks: [],
  reactions: {},
  messageState: false,
};

/** The key of a message's reactions in `SynbotData.reactions`. */
export function reactionKey(threadId: string, messageId: string): string {
  return `${threadId}:${messageId}`;
}

export function snapshotToData(snapshot: BotsSnapshot): SynbotData {
  const reactions: Record<string, readonly string[]> = {};
  for (const entry of snapshot.reactions ?? []) {
    if (entry.emoji.length > 0)
      reactions[reactionKey(entry.threadId, entry.messageId)] = entry.emoji;
  }
  return {
    bots: snapshot.bots,
    settings: snapshot.settings,
    delegations: snapshot.delegations,
    tasks: snapshot.tasks,
    reactions,
    messageState: snapshot.reactions !== undefined,
  };
}

const upsertBy = <T>(items: readonly T[], next: T, same: (item: T) => boolean): readonly T[] => {
  const index = items.findIndex(same);
  if (index < 0) return [...items, next];
  const copy = [...items];
  copy[index] = next;
  return copy;
};

/** Applies one stream event. Older revisions of a task never overwrite newer ones. */
export function applyBotStreamEvent(data: SynbotData, event: BotStreamEvent): SynbotData {
  switch (event.type) {
    case "snapshot":
      return snapshotToData(event.snapshot);
    case "bot-upserted":
      return { ...data, bots: upsertBy(data.bots, event.bot, (bot) => bot.id === event.bot.id) };
    case "bot-removed":
      return {
        ...data,
        bots: data.bots.filter((bot) => bot.id !== event.botId),
        tasks: data.tasks.filter((entry) => entry.botId !== event.botId),
      };
    case "settings-updated":
      return { ...data, settings: event.settings };
    case "delegation-upserted":
      return {
        ...data,
        delegations: upsertBy(
          data.delegations,
          event.delegation,
          (delegation) => delegation.id === event.delegation.id,
        ),
      };
    case "task-upserted": {
      const existing = data.tasks.find((entry) => entry.task.id === event.task.id);
      if (existing && existing.task.revision > event.task.revision) return data;
      return {
        ...data,
        tasks: upsertBy(
          data.tasks,
          { botId: event.botId, task: event.task },
          (entry) => entry.task.id === event.task.id,
        ),
      };
    }
    case "reactions-updated": {
      const key = reactionKey(event.reactions.threadId, event.reactions.messageId);
      const { [key]: _previous, ...rest } = data.reactions;
      return {
        ...data,
        reactions:
          event.reactions.emoji.length > 0 ? { ...rest, [key]: event.reactions.emoji } : rest,
      };
    }
  }
}

const byName = (left: Bot, right: Bot) => left.name.localeCompare(right.name);

/** SynBot first, then pinned bots, then the rest; each group by name. */
export function orderedBots(bots: readonly Bot[]): {
  readonly main: Bot | null;
  readonly pinned: readonly Bot[];
  readonly others: readonly Bot[];
} {
  return {
    main: bots.find((bot) => bot.kind === "main") ?? null,
    pinned: bots.filter((bot) => bot.kind !== "main" && bot.pinned).toSorted(byName),
    others: bots.filter((bot) => bot.kind !== "main" && !bot.pinned).toSorted(byName),
  };
}

/** Waiting on the user: an approval, a question or a proposal to answer. */
export function botNeedsYou(bot: Pick<Bot, "status">): boolean {
  return bot.status === "waiting";
}

/** The rail badge: bots waiting on the user. */
export function synbotNeedsYouCount(data: SynbotData): number {
  return data.bots.filter(botNeedsYou).length;
}

/** A task in one of these states has not ended: it is still its bot's work in progress, and
 * Stop still has something to stop. */
export const OPEN_TASK_STATES: ReadonlySet<HubWorkItem["state"]> = new Set([
  "queued",
  "starting",
  "working",
  "waiting",
]);

/**
 * Whether Stop all would stop anything: a bot working or waiting for the user, a task queued
 * or running, or a hand-off that has not ended.
 */
export function synbotHasStoppableWork(data: SynbotData): boolean {
  return synbotRunningCount(data) > 0;
}

/**
 * How many bots Stop all would stop, for its "· 2 running": each bot counted once whether it
 * works or waits for the user, has a task queued or running, or was handed a hand-off that has
 * not ended.
 */
export function synbotRunningCount(data: SynbotData): number {
  const running = new Set<string>();
  for (const bot of data.bots) {
    if (bot.status === "working" || bot.status === "waiting") running.add(bot.id);
  }
  for (const entry of data.tasks) {
    if (OPEN_TASK_STATES.has(entry.task.state)) running.add(entry.botId);
  }
  for (const delegation of data.delegations) {
    if (!BOT_DELEGATION_TERMINAL_STATES.has(delegation.state)) running.add(delegation.toBotId);
  }
  return running.size;
}

/** What a sidebar row's status line says (HoloBot's list): "Waiting on you: <its last word>"
 * while it waits on the user, its last word while idle, else its status (its work, or its role
 * when it has said nothing yet). */
export type SidebarRowLine =
  | { readonly kind: "waiting"; readonly preview: string | null }
  | { readonly kind: "preview"; readonly text: string }
  | { readonly kind: "status" };

export function sidebarRowLine(status: Bot["status"], preview: string | null): SidebarRowLine {
  const words = preview?.trim() ? preview : null;
  if (status === "waiting") return { kind: "waiting", preview: words };
  if (status === "working" || words === null) return { kind: "status" };
  return { kind: "preview", text: words };
}

/** A sidebar row's one mark at its far right: amber while the bot waits on the user, else the
 * blue unread dot while its chat has news; none while it only works (its face shows that). */
export function sidebarRowMark(
  status: Bot["status"],
  unread: boolean,
): "waiting" | "unread" | null {
  if (status === "waiting") return "waiting";
  return unread ? "unread" : null;
}

/** A bot's tasks, newest first. */
export function tasksForBot(data: SynbotData, botId: ProjectId): readonly HubWorkItem[] {
  return data.tasks
    .filter((entry) => entry.botId === botId)
    .map((entry) => entry.task)
    .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export function delegationById(data: SynbotData, id: string): BotDelegation | null {
  return data.delegations.find((delegation) => delegation.id === id) ?? null;
}

/** The live brief of the delegation `id`, or null when it is not among `delegations`. */
export function delegationBrief(delegations: readonly BotDelegation[], id: string): string | null {
  return delegations.find((delegation) => delegation.id === id)?.brief ?? null;
}

/** The task that runs in `threadId` with the bot that owns it, if any. */
export function taskEntryForThread(
  data: SynbotData,
  threadId: string,
): SynbotData["tasks"][number] | undefined {
  return data.tasks.find((entry) => entry.task.workerThreadId === threadId);
}

export function botById(data: SynbotData, id: string | null | undefined): Bot | null {
  if (!id) return null;
  return data.bots.find((bot) => bot.id === id) ?? null;
}

/**
 * The bot the SynBot page shows for `?bot=`: that bot, or SynBot when the parameter is absent or
 * names a bot that is gone (a removed bot, an old notification link). The page and the sidebar
 * both read it, so the highlighted row is always the open thread.
 */
export function selectedBot(data: SynbotData, id: string | null | undefined): Bot | null {
  return botById(data, id) ?? orderedBots(data.bots).main;
}

export function botByThreadId(data: SynbotData, threadId: string | null | undefined): Bot | null {
  if (!threadId) return null;
  return data.bots.find((bot) => bot.threadId === threadId) ?? null;
}

/**
 * The bot whose rules apply in `threadId`: the bot whose chat it is, or whose task runs in it.
 * Null for any other thread, and for a host that predates rules (its bots carry none).
 */
export function ruleBotForThread(
  data: SynbotData,
  threadId: string | null | undefined,
): Bot | null {
  if (!threadId) return null;
  const bot =
    botByThreadId(data, threadId) ?? botById(data, taskEntryForThread(data, threadId)?.botId);
  return bot && bot.rules !== undefined ? bot : null;
}

/**
 * Whether a pending approval may become a bot's rule: a command approval (never a file, network,
 * permission, tool or Computer request) from a provider whose request carries the exact
 * command. The server checks the request itself again.
 */
export function offersBotRule(
  approval: { readonly requestKind: string; readonly approvalScope?: string | undefined },
  provider: string | null | undefined,
): boolean {
  return (
    approval.requestKind === "command" &&
    approval.approvalScope === undefined &&
    typeof provider === "string" &&
    BOT_RULE_PROVIDERS.has(provider)
  );
}

/**
 * Whether the SynBot page re-opens its stream because the account's plan now shows Alto while
 * the server still says a subscription is required. Once per grant: if the server keeps refusing
 * (its own check failed, or it disagrees), retrying on every refusal would loop with no pause.
 * `retried` is the caller's memory; a plan that loses Alto clears it.
 */
export function altoGrantRetry(input: {
  readonly granted: boolean;
  readonly subscriptionRequired: boolean;
  readonly retried: boolean;
}): { readonly retry: boolean; readonly retried: boolean } {
  if (!input.granted) return { retry: false, retried: false };
  if (!input.subscriptionRequired || input.retried) return { retry: false, retried: input.retried };
  return { retry: true, retried: true };
}
