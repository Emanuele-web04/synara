// FILE: QuickChatSurface.tsx
// Purpose: The quick chat card: the composer's prompt editor, the target project, and the
//          composer's access, model and effort pickers. Enter sends it as a new chat; Escape,
//          a click beside the card, or the shortcut again hides the window.
// Layer: Quick chat UI component
// Exports: QuickChatSurface

import type { ProjectId } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useAppSettings } from "~/appSettings";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "~/components/ComposerPromptEditor";
import { SendButtonSpinner } from "~/components/chat/ChatComposerFooter";
import {
  COMPOSER_ACTION_CIRCLE_CLASS_NAME,
  COMPOSER_EDITOR_MIN_HEIGHT_CLASS_NAME,
  COMPOSER_EDITOR_PADDING_CLASS_NAME,
  COMPOSER_EDITOR_TYPOGRAPHY_CLASS_NAME,
  COMPOSER_INPUT_SURFACE_CLASS_NAME,
} from "~/components/chat/composerPickerStyles";
import {
  ScratchModelPickers,
  ScratchRuntimeControls,
} from "~/components/chat/ScratchAgentControls";
import { ProjectChipPicker } from "~/components/ProjectChipPicker";
import { Button } from "~/components/ui/button";
import { resolveNewThreadRuntimeMode, useComposerDraftStore } from "~/composerDraftStore";
import { useNewChatDefault } from "~/hooks/useNewChatDefault";
import { useProviderStatusesForLocalConfig } from "~/hooks/useProviderStatusesForLocalConfig";
import { useScratchComposerDraft } from "~/hooks/useScratchComposerDraft";
import { useScratchModelCatalog } from "~/hooks/useScratchModelCatalog";
import { useTranslation } from "~/i18n";
import { useLatestProjectStore } from "~/latestProjectStore";
import { hasOpenDismissibleOverlay } from "~/lib/editableEventTarget";
import { ComposerSendArrowIcon } from "~/lib/icons";
import { resolveProviderDiscoveryCwd } from "~/lib/providerDiscovery";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { isOrdinarySpaceProject } from "~/lib/spaces";
import { cn } from "~/lib/utils";
import { useStore } from "~/store";
import { createProjectLastActivityAtSelector } from "~/storeSelectors";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import { resolveQuickChatProjectId, shouldHideQuickChatOnEscape } from "./quickChat.logic";
import { useQuickChatSend } from "./useQuickChatSend";

const NO_TERMINAL_CONTEXTS = [] as const;
const ignoreTerminalContextRemoval = () => undefined;
// Text pastes insert as typed; the quick chat takes no attachments.
const pasteAsText = () => undefined;

function hideQuickChat(): void {
  void window.desktopBridge?.quickChat?.hide();
}

export function QuickChatSurface({
  onShown,
  onSent,
}: {
  /** Each time the shortcut shows the window; true when the prompt is still empty. */
  onShown: (promptIsEmpty: boolean) => void;
  onSent: () => void;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const providerStatuses = useProviderStatusesForLocalConfig();
  const newChatDefault = useNewChatDefault(settings);
  const draft = useScratchComposerDraft({ newChatDefault, settings });
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const [cursor, setCursor] = useState(0);

  const projects = useStore((state) => state.projects);
  const [selectProjectLastActivityAt] = useState(createProjectLastActivityAtSelector);
  const lastActivityAt = useStore(selectProjectLastActivityAt);
  const latestProjectId = useLatestProjectStore((state) => state.latestProjectId);
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((state) => state.groupsWorkspaceRoot);
  const workspacePaths = { homeDir, chatWorkspaceRoot, groupsWorkspaceRoot };
  const [pickedProjectId, setPickedProjectId] = useState<ProjectId | null>(null);
  const projectOptions = projects
    .filter((project) => isOrdinarySpaceProject(project, workspacePaths))
    .map((project) => ({ id: project.id, name: project.name, spaceId: project.spaceId ?? null }));
  const projectId =
    (pickedProjectId && projectOptions.some((option) => option.id === pickedProjectId)
      ? pickedProjectId
      : null) ??
    resolveQuickChatProjectId({ projects, latestProjectId, lastActivityAt, workspacePaths });
  const projectCwd = projects.find((project) => project.id === projectId)?.cwd ?? null;

  const [initialRuntimeMode] = useState(resolveNewThreadRuntimeMode);
  const catalog = useScratchModelCatalog({
    draft,
    providerStatuses,
    initialRuntimeMode,
    discoveryCwd: resolveProviderDiscoveryCwd({
      activeThreadWorktreePath: null,
      activeProjectCwd: projectCwd,
      serverCwd: serverConfigQuery.data?.cwd ?? null,
    }),
  });
  const { isSending, canSend, send } = useQuickChatSend({
    draft,
    catalog,
    providerStatuses,
    projectId,
    onSent,
  });

  const { scratchThreadId } = draft;
  useEffect(() => {
    editorRef.current?.focusAtEnd();
    return window.desktopBridge?.quickChat?.onShown(() => {
      const prompt = useComposerDraftStore.getState().draftsByThreadId[scratchThreadId]?.prompt;
      const promptIsEmpty = (prompt ?? "").trim().length === 0;
      if (!promptIsEmpty) editorRef.current?.focusAtEnd();
      onShown(promptIsEmpty);
    });
  }, [onShown, scratchThreadId]);

  useEffect(() => {
    // Capture phase: the editor can consume Escape before it bubbles. Menus and pickers
    // open inside the window take it first.
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !shouldHideQuickChatOnEscape({
          key: event.key,
          modifiers: event.metaKey || event.ctrlKey || event.altKey || event.shiftKey,
          defaultPrevented: event.defaultPrevented,
          isComposing: event.isComposing,
          overlayOpen: hasOpenDismissibleOverlay(),
        })
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      hideQuickChat();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return (
    // The window is taller than the card so menus can open below it; that room is
    // see-through, and a click there dismisses the window like a click outside it.
    <div
      className="flex h-full w-full flex-col items-stretch px-3 pt-3"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) hideQuickChat();
      }}
    >
      <form
        data-chat-composer-surface=""
        className={cn(COMPOSER_INPUT_SURFACE_CLASS_NAME, "flex flex-col")}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <div className={cn(COMPOSER_EDITOR_PADDING_CLASS_NAME, "max-h-56 overflow-y-auto")}>
          <ComposerPromptEditor
            ref={editorRef}
            value={draft.prompt}
            cursor={cursor}
            terminalContexts={NO_TERMINAL_CONTEXTS}
            disabled={isSending}
            placeholder={t("chat:emptyState_whatToWorkOn")}
            className={cn(
              COMPOSER_EDITOR_MIN_HEIGHT_CLASS_NAME,
              COMPOSER_EDITOR_TYPOGRAPHY_CLASS_NAME,
            )}
            onRemoveTerminalContext={ignoreTerminalContextRemoval}
            onChange={(nextValue, nextCursor) => {
              draft.setPrompt(nextValue);
              setCursor(nextCursor);
            }}
            onCommandKeyDown={(key, event) => {
              if (key !== "Enter" || event.shiftKey) return false;
              void send();
              return true;
            }}
            onPaste={pasteAsText}
          />
        </div>
        <div className="flex items-center justify-between gap-2 px-2 pb-2">
          <div className="flex min-w-0 items-center gap-1">
            {projectOptions.length > 0 ? (
              <ProjectChipPicker
                projectOptions={projectOptions}
                selectedProjectId={projectId}
                onProjectIdChange={setPickedProjectId}
                ariaLabel={t("common:quickChat_chooseProject")}
              />
            ) : null}
            <ScratchRuntimeControls draft={draft} catalog={catalog} />
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <ScratchModelPickers
              draft={draft}
              catalog={catalog}
              providerStatuses={providerStatuses}
            />
            <Button
              type="submit"
              variant="prominent"
              size="icon-xs"
              className={COMPOSER_ACTION_CIRCLE_CLASS_NAME}
              disabled={!canSend}
              aria-label={isSending ? t("chat:sending") : t("chat:composer_sendMessage")}
            >
              {isSending ? (
                <SendButtonSpinner />
              ) : (
                <ComposerSendArrowIcon
                  aria-hidden="true"
                  className="size-5 shrink-0 translate-y-px"
                />
              )}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
