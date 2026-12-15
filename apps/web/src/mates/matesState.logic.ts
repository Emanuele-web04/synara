// FILE: matesState.logic.ts
// Purpose: Pure SynMate client state: applies `mates.*` stream events to a snapshot and derives
//          what the page shows (sidebar order, attention counts, a mate's tasks and delegations).
// Layer: Web domain logic (no React, no I/O)
// Exports: MatesData, EMPTY_MATES_DATA, applyMateStreamEvent, reactionKey, orderedMates, mateNeedsYou,
//          matesNeedsYouCount, matesHasStoppableWork, matesRunningCount, sidebarRowLine,
//          SidebarRowLine, sidebarRowMark, tasksForMate,
//          delegationById, mateById, selectedMate, matesPageThreadIds, isMatesPagePath,
//          matesPageThreadIdsAt, mateByThreadId,
//          ruleMateForThread,
//          offersMateRule, altoGrantRetry

import type {
  Mate,
  MateDelegation,
  MateSettings,
  MateStreamEvent,
  MatesSnapshot,
  HubWorkItem,
  ProjectId,
} from "@synara/contracts";
import {
  ThreadId,
  MATE_DELEGATION_TERMINAL_STATES,
  MATE_RULE_PROVIDERS,
  DEFAULT_MATE_SETTINGS,
} from "@synara/contracts";

export interface MatesTask {
  readonly mateId: ProjectId;
  readonly task: HubWorkItem;
}

export interface MatesData {
  readonly mates: readonly Mate[];
  readonly settings: MateSettings;
  readonly delegations: readonly MateDelegation[];
  readonly tasks: readonly MatesTask[];
  /** The user's emoji per message, by `reactionKey`. */
  readonly reactions: Readonly<Record<string, readonly string[]>>;
  /**
   * The host keeps reactions and read marks (`mates.react`, `mates.markRead`). A host that
   * predates them sends no `reactions` in its snapshot, and the client never calls them there.
   */
  readonly messageState: boolean;
}

export const EMPTY_MATES_DATA: MatesData = {
  mates: [],
  settings: DEFAULT_MATE_SETTINGS,
  delegations: [],
  tasks: [],
  reactions: {},
  messageState: false,
};

/** The key of a message's reactions in `MatesData.reactions`. */
export function reactionKey(threadId: string, messageId: string): string {
  return `${threadId}:${messageId}`;
}

export function snapshotToData(snapshot: MatesSnapshot): MatesData {
  const reactions: Record<string, readonly string[]> = {};
  for (const entry of snapshot.reactions ?? []) {
    if (entry.emoji.length > 0)
      reactions[reactionKey(entry.threadId, entry.messageId)] = entry.emoji;
  }
  return {
    mates: snapshot.mates,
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
export function applyMateStreamEvent(data: MatesData, event: MateStreamEvent): MatesData {
  switch (event.type) {
    case "snapshot":
      return snapshotToData(event.snapshot);
    case "mate-upserted":
      return {
        ...data,
        mates: upsertBy(data.mates, event.mate, (mate) => mate.id === event.mate.id),
      };
    case "mate-removed":
      return {
        ...data,
        mates: data.mates.filter((mate) => mate.id !== event.mateId),
        tasks: data.tasks.filter((entry) => entry.mateId !== event.mateId),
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
          { mateId: event.mateId, task: event.task },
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

const byName = (left: Pick<Mate, "name">, right: Pick<Mate, "name">) =>
  left.name.localeCompare(right.name);

/** SynMate first, then pinned mates, then the rest; each group by name. */
export function orderedMates<T extends Pick<Mate, "kind" | "name" | "pinned">>(
  mates: readonly T[],
): {
  readonly main: T | null;
  readonly pinned: readonly T[];
  readonly others: readonly T[];
} {
  return {
    main: mates.find((mate) => mate.kind === "main") ?? null,
    pinned: mates.filter((mate) => mate.kind !== "main" && mate.pinned).toSorted(byName),
    others: mates.filter((mate) => mate.kind !== "main" && !mate.pinned).toSorted(byName),
  };
}

/** Waiting on the user: an approval, a question or a proposal to answer. */
export function mateNeedsYou(mate: Pick<Mate, "status">): boolean {
  return mate.status === "waiting";
}

/** The rail badge: mates waiting on the user. */
export function matesNeedsYouCount(data: MatesData): number {
  return data.mates.filter(mateNeedsYou).length;
}

/** A task in one of these states has not ended: it is still its mate's work in progress, and
 * Stop still has something to stop. */
export const OPEN_TASK_STATES: ReadonlySet<HubWorkItem["state"]> = new Set([
  "queued",
  "starting",
  "working",
  "waiting",
]);

/**
 * Whether Stop all would stop anything: a mate working or waiting for the user, a task queued
 * or running, or a hand-off that has not ended.
 */
export function matesHasStoppableWork(data: MatesData): boolean {
  return matesRunningCount(data) > 0;
}

/**
 * How many mates Stop all would stop, for its "· 2 running": each mate counted once whether it
 * works or waits for the user, has a task queued or running, or was handed a hand-off that has
 * not ended.
 */
export function matesRunningCount(data: MatesData): number {
  const running = new Set<string>();
  for (const mate of data.mates) {
    if (mate.status === "working" || mate.status === "waiting") running.add(mate.id);
  }
  for (const entry of data.tasks) {
    if (OPEN_TASK_STATES.has(entry.task.state)) running.add(entry.mateId);
  }
  for (const delegation of data.delegations) {
    if (!MATE_DELEGATION_TERMINAL_STATES.has(delegation.state)) running.add(delegation.toMateId);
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

export function sidebarRowLine(status: Mate["status"], preview: string | null): SidebarRowLine {
  const words = preview?.trim() ? preview : null;
  if (status === "waiting") return { kind: "waiting", preview: words };
  if (status === "working" || words === null) return { kind: "status" };
  return { kind: "preview", text: words };
}

/** A sidebar row's one mark at its far right: amber while the mate waits on the user, else the
 * blue unread dot while its chat has news; none while it only works (its face shows that). */
export function sidebarRowMark(
  status: Mate["status"],
  unread: boolean,
): "waiting" | "unread" | null {
  if (status === "waiting") return "waiting";
  return unread ? "unread" : null;
}

/** A mate's tasks, newest first. */
export function tasksForMate(data: MatesData, mateId: ProjectId): readonly HubWorkItem[] {
  return data.tasks
    .filter((entry) => entry.mateId === mateId)
    .map((entry) => entry.task)
    .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export function delegationById(data: MatesData, id: string): MateDelegation | null {
  return data.delegations.find((delegation) => delegation.id === id) ?? null;
}

/** The live brief of the delegation `id`, or null when it is not among `delegations`. */
export function delegationBrief(delegations: readonly MateDelegation[], id: string): string | null {
  return delegations.find((delegation) => delegation.id === id)?.brief ?? null;
}

/** The task that runs in `threadId` with the mate that owns it, if any. */
export function taskEntryForThread(
  data: MatesData,
  threadId: string,
): MatesData["tasks"][number] | undefined {
  return data.tasks.find((entry) => entry.task.workerThreadId === threadId);
}

export function mateById(
  data: Pick<MatesData, "mates">,
  id: string | null | undefined,
): Mate | null {
  if (!id) return null;
  return data.mates.find((mate) => mate.id === id) ?? null;
}

/**
 * The mate the Mates page shows for `?mate=`: that mate, or SynMate when the parameter is absent or
 * names a mate that is gone (a removed mate, an old notification link). The page and the sidebar
 * both read it, so the highlighted row is always the open thread.
 */
export function selectedMate(
  data: Pick<MatesData, "mates">,
  id: string | null | undefined,
): Mate | null {
  return mateById(data, id) ?? orderedMates(data.mates).main;
}

/**
 * The threads the Mates page shows for its `?mate=` / `?task=` search: the selected mate's chat
 * and the task open beside it. They are on screen like a chat route's thread, so the app must
 * keep their detail live; an off-screen lease would leave the chat empty (only its task cards)
 * whenever other running threads take the stream slots.
 */
export function matesPageThreadIds(
  data: Pick<MatesData, "mates">,
  search: { readonly mate?: string | null | undefined; readonly task?: string | null | undefined },
): ThreadId[] {
  const ids: ThreadId[] = [];
  const mateThreadId = selectedMate(data, search.mate)?.threadId;
  if (mateThreadId) ids.push(mateThreadId);
  if (search.task && search.task !== mateThreadId) ids.push(ThreadId.makeUnsafe(search.task));
  return ids;
}

/** Whether `pathname` is the Mates page. */
export function isMatesPagePath(pathname: string): boolean {
  return pathname === "/mates" || pathname === "/mates/";
}

const NO_THREAD_IDS: readonly ThreadId[] = [];

/** `matesPageThreadIds` for a router location: none when it is not the Mates page. */
export function matesPageThreadIdsAt(
  data: Pick<MatesData, "mates">,
  location: { readonly pathname: string; readonly search: unknown },
): readonly ThreadId[] {
  if (!isMatesPagePath(location.pathname)) return NO_THREAD_IDS;
  const search = (location.search ?? {}) as { readonly mate?: unknown; readonly task?: unknown };
  return matesPageThreadIds(data, {
    mate: typeof search.mate === "string" ? search.mate : null,
    task: typeof search.task === "string" ? search.task : null,
  });
}

export function mateByThreadId(data: MatesData, threadId: string | null | undefined): Mate | null {
  if (!threadId) return null;
  return data.mates.find((mate) => mate.threadId === threadId) ?? null;
}

/**
 * The mate whose rules apply in `threadId`: the mate whose chat it is, or whose task runs in it.
 * Null for any other thread, and for a host that predates rules (its mates carry none).
 */
export function ruleMateForThread(
  data: MatesData,
  threadId: string | null | undefined,
): Mate | null {
  if (!threadId) return null;
  const mate =
    mateByThreadId(data, threadId) ?? mateById(data, taskEntryForThread(data, threadId)?.mateId);
  return mate && mate.rules !== undefined ? mate : null;
}

/**
 * Whether a pending approval may become a mate's rule: a command approval (never a file, network,
 * permission, tool or Computer request) from a provider whose request carries the exact
 * command. The server checks the request itself again.
 */
export function offersMateRule(
  approval: { readonly requestKind: string; readonly approvalScope?: string | undefined },
  provider: string | null | undefined,
): boolean {
  return (
    approval.requestKind === "command" &&
    approval.approvalScope === undefined &&
    typeof provider === "string" &&
    MATE_RULE_PROVIDERS.has(provider)
  );
}

/**
 * Whether the Mates page re-opens its stream because the account's plan now shows Alto while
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
