// FILE: TaskHandOff.tsx
// Purpose: The task card's "Hand it to an agent" controls: which agent and model, where it
//          runs, and Start. The agent gets the to-do's title and note, so there is no second
//          prompt to fill in. The rest — reusing an existing chat, access — sits behind "More
//          options". Model state rides on a scratch composer draft so the shared composer
//          pickers work unchanged; the start logic lives in useTaskDelegation. The card can
//          start it too (⌘↵ anywhere on it) through `startRef`. The list view's (Beta)
//          quick-add line carries the same agent and place pickers: ⌘↵ there adds the typed
//          task and hands it off in one go.
// Layer: Tasks UI component
// Exports: TaskHandOff, TaskQuickAddHandOff

import type { Todo, TodoCreateInput, TodoUpdateInput } from "@synara/contracts";
import { applyClaudePromptEffortPrefix, isClaudeUltrathinkPrompt } from "@synara/shared/model";
import { useQuery } from "@tanstack/react-query";
import { type RefObject, useEffect, useMemo, useState } from "react";

import { useAppSettings } from "~/appSettings";
import {
  ScratchModelPickers,
  ScratchRuntimeControls,
} from "~/components/chat/ScratchAgentControls";
import { useProviderStatusesForLocalConfig } from "~/hooks/useProviderStatusesForLocalConfig";
import { useNewChatDefault } from "~/hooks/useNewChatDefault";
import { useScratchComposerDraft } from "~/hooks/useScratchComposerDraft";
import { useScratchModelCatalog } from "~/hooks/useScratchModelCatalog";
import { getSubmitShortcutKeyShortcuts, SubmitShortcutKbd } from "~/components/ui/kbd";
import { LoaderCircleIcon } from "~/lib/icons";
import { resolveProviderDiscoveryCwd } from "~/lib/providerDiscovery";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { cn } from "~/lib/utils";
import { useComposerDraftStore } from "../../composerDraftStore";
import { TaskActionButton, TaskCardLabel, TaskPillButton } from "./TaskCardPrimitives";
import { TaskDelegateChatPicker } from "./TaskDelegateChatPicker";
import { TaskDelegateTargetPicker } from "./TaskDelegateTargetPicker";
import type { TaskQuickAddDraft } from "./TaskQuickAdd";
import type { NewTaskDefaults } from "./taskListView.logic";
import { buildDelegationPrompt, newTodoId } from "./tasks.logic";
import { useTaskDelegateChat } from "./useTaskDelegateChat";
import { useTaskDelegateTarget } from "./useTaskDelegateTarget";
import { useTaskDelegation } from "./useTaskDelegation";
import { useTranslation } from "~/i18n";

/** Which agent and model, and where it runs: the state both hand-off forms pick from. */
function useTaskAgentChoice(todo: Pick<Todo, "projectId">, initialPrompt: string) {
  const { settings } = useAppSettings();
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const providerStatuses = useProviderStatusesForLocalConfig();
  const newChatDefault = useNewChatDefault(settings);
  const draft = useScratchComposerDraft({ newChatDefault, settings, initialPrompt });
  const { scratchThreadId } = draft;
  const runIn = useTaskDelegateTarget(todo.projectId);
  const { target, targetProject } = runIn;
  const catalog = useScratchModelCatalog({
    draft,
    providerStatuses,
    discoveryCwd: resolveProviderDiscoveryCwd({
      activeThreadWorktreePath: null,
      activeProjectCwd: target?.kind === "folder" ? target.path : (targetProject?.cwd ?? null),
      serverCwd: serverConfigQuery.data?.cwd ?? null,
    }),
  });
  // Picking Ultrathink writes its keyword into the draft's prompt, so that choice is read
  // from there and carried onto the to-do's own prompt.
  const withPickedEffort = (prompt: string) => {
    const draftPrompt = useComposerDraftStore.getState().draftsByThreadId[scratchThreadId]?.prompt;
    return isClaudeUltrathinkPrompt(draftPrompt) && !isClaudeUltrathinkPrompt(prompt)
      ? applyClaudePromptEffortPrefix(prompt, "ultrathink")
      : prompt;
  };
  return { draft, catalog, providerStatuses, runIn, withPickedEffort };
}

export function TaskHandOff({
  todo,
  readTodo,
  onLinkChat,
  startRef,
}: {
  todo: Todo;
  /** The to-do with any title or note edit already saved, even one its render hasn't seen. */
  readTodo: () => Todo;
  /** Records the chat on the to-do; runs before anything is sent, and throwing aborts. */
  onLinkChat: (input: TodoUpdateInput) => Promise<unknown>;
  /** Set to this hand-off's Start while it is mounted. */
  startRef: RefObject<(() => void) | null>;
}) {
  const { t } = useTranslation();

  const { draft, catalog, providerStatuses, runIn, withPickedEffort } = useTaskAgentChoice(
    todo,
    buildDelegationPrompt(todo),
  );
  const chat = useTaskDelegateChat(todo.id);
  const { existingChat } = chat;
  // An existing chat picked there changes what Start does, so its row stays visible.
  const [showsMore, setShowsMore] = useState(false);

  const { isStarting, canStart, handleStart } = useTaskDelegation({
    todo,
    onLinkChat,
    onDelegated: undefined,
    // The agent gets the to-do's latest title and note.
    readPrompt: () => withPickedEffort(buildDelegationPrompt(readTodo())),
    draft,
    catalog,
    providerStatuses,
    target: runIn.target,
    existingChat,
  });
  useEffect(() => {
    startRef.current = () => void handleStart();
    return () => {
      startRef.current = null;
    };
  });

  return (
    <section aria-label={t("common:handItToAnAgent")} className="flex flex-col gap-1.5">
      <TaskCardLabel>{t("common:handItToAnAgent")}</TaskCardLabel>
      {existingChat ? null : (
        <div className="-ml-1.5 flex min-w-0 flex-wrap items-center gap-0.5">
          <ScratchModelPickers
            draft={draft}
            catalog={catalog}
            providerStatuses={providerStatuses}
          />
          <TaskDelegateTargetPicker runIn={runIn} />
        </div>
      )}

      {showsMore || existingChat ? (
        <div className="-ml-1.5 flex min-w-0 flex-wrap items-center gap-0.5">
          <TaskDelegateChatPicker chat={chat} />
          {existingChat ? null : <ScratchRuntimeControls draft={draft} catalog={catalog} />}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-1">
        <button
          type="button"
          aria-expanded={showsMore}
          onClick={() => setShowsMore((current) => !current)}
          className="text-ui-sm text-muted-foreground outline-none hover:text-foreground focus-visible:underline"
        >
          {showsMore ? t("common:fewerOptions") : t("common:moreOptions")}
        </button>
        <TaskActionButton
          disabled={!canStart}
          onClick={() => void handleStart()}
          className={cn("gap-2", isStarting && "cursor-progress")}
        >
          {isStarting ? <LoaderCircleIcon className="size-3.5 animate-spin" /> : null}
          {t("common:start")}
        </TaskActionButton>
      </div>
    </section>
  );
}

/**
 * The list view's quick-add line, past the title: the agent and place pickers and Start
 * (⌘↵ in the line). Start adds the typed task and hands it to that agent, as the card's
 * Start would. Stays mounted while the line is empty, since a start in flight reads its
 * picks; it only hides then.
 */
export function TaskQuickAddHandOff({
  draftTitle,
  defaults,
  onCreate,
  onLinkChat,
  startRef,
}: {
  draftTitle: TaskQuickAddDraft;
  /** What the new to-do starts with, e.g. the list's filters. */
  defaults: NewTaskDefaults;
  onCreate: (input: TodoCreateInput, options: { onError: () => void }) => void;
  /** Records the chat on the to-do; runs before anything is sent, and throwing aborts. */
  onLinkChat: (input: TodoUpdateInput) => Promise<unknown>;
  /** Set to this Start while it is mounted: the line's ⌘↵. */
  startRef: RefObject<(() => void) | null>;
}) {
  const { t } = useTranslation();
  // The id the next to-do gets, known up front so the hand-off can link its chat to it.
  const [nextId, setNextId] = useState(newTodoId);
  const title = draftTitle.title.trim();
  const todo = useMemo<Todo>(
    () => ({
      id: nextId,
      title,
      notes: "",
      status: "todo",
      labels: [],
      priority: defaults.priority ?? "none",
      projectId: defaults.projectId ?? null,
      dueDate: defaults.dueDate ?? null,
      threadId: null,
      delegationBaseTurnId: null,
      linkedAt: null,
      completedAt: null,
      createdAt: "",
      updatedAt: "",
    }),
    [defaults.dueDate, defaults.priority, defaults.projectId, nextId, title],
  );
  const { draft, catalog, providerStatuses, runIn, withPickedEffort } = useTaskAgentChoice(
    todo,
    "",
  );
  const { isStarting, canStart, handleStart } = useTaskDelegation({
    todo,
    onLinkChat,
    onDelegated: undefined,
    readPrompt: () => withPickedEffort(buildDelegationPrompt(todo)),
    draft,
    catalog,
    providerStatuses,
    target: runIn.target,
    existingChat: null,
  });

  const start = () => {
    if (!canStart || title.length === 0) return;
    const taken = draftTitle.take();
    if (!taken) return;
    // The link waits for this create to land (useTodoMutations), so no await here.
    onCreate({ id: todo.id, title: taken.title, ...defaults }, { onError: taken.onError });
    void handleStart();
    setNextId(newTodoId());
  };
  useEffect(() => {
    startRef.current = start;
    return () => {
      startRef.current = null;
    };
  });

  return (
    <div
      className={cn(
        "-my-1 ms-auto flex min-w-0 flex-wrap items-center gap-0.5",
        title.length === 0 && !isStarting && "hidden",
      )}
    >
      <ScratchModelPickers draft={draft} catalog={catalog} providerStatuses={providerStatuses} />
      <TaskDelegateTargetPicker runIn={runIn} />
      <TaskPillButton
        disabled={!canStart || title.length === 0}
        onClick={start}
        aria-keyshortcuts={getSubmitShortcutKeyShortcuts()}
        aria-label={t("common:task_startWithAgent")}
        className={cn("gap-1.5 text-foreground", isStarting && "cursor-progress")}
      >
        {isStarting ? <LoaderCircleIcon className="size-3.5 animate-spin" /> : null}
        {t("common:start")}
        <SubmitShortcutKbd className="max-sm:hidden" />
      </TaskPillButton>
    </div>
  );
}
