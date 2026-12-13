import {
  ThreadId,
  type ModelSlug,
  type ProviderInstanceId,
  type ProviderKind,
  type ResolvedKeybindingsConfig,
} from "@synara/contracts";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffect } from "react";
import { readStarredModelSlugs } from "~/lib/starredModels";
import { isMacNavigatorPlatform } from "~/lib/utils";
import { projectScriptIdFromCommand } from "~/projectScripts";
import { isElectron } from "../../env";
import { resolveShortcutCommand } from "../../keybindings";
import {
  closeBottomTerminalPane,
  focusedBottomTerminalPane,
  focusedDockTerminalPaneId,
} from "../../hooks/useTerminalSurfaceController";
import { useBottomTerminalStore } from "../../bottomTerminalStore";
import { isEditableEventTarget } from "../../lib/editableEventTarget";
import { isCodeEditorFocused } from "../../lib/codeEditorFocus";
import { isTerminalFocused } from "../../lib/terminalFocus";
import type { Project } from "../../types";
import { type Thread } from "../../types";
import { resolveCycledModelSlug } from "../ChatView.logic";
import { collectForegroundRunningSubagentStripItems } from "./ComposerSubagentStrip.logic";
import { eventTargetsInAppBrowser, shouldCaptureChatFindShortcut } from "./threadFind.logic";
import { useChatProjectScripts } from "./useChatProjectScripts";
import { useChatProviderModels } from "./useChatProviderModels";
import { useChatTerminalController } from "./useChatTerminalController";
import { useChatWorkLog } from "./useChatWorkLog";
import { useComposerVoiceController } from "./useComposerVoiceController";
import { toastManager } from "../ui/toast";
import type { ComposerModelSelectionOptions } from "./ComposerModelPicker";
import { MODEL_PICKER_POPUP_ATTRIBUTE } from "./ComposerModelPicker.logic";
function eventTargetsComposer(
  event: globalThis.KeyboardEvent,
  composerForm: HTMLFormElement | null,
): boolean {
  if (!composerForm) return false;
  const target = event.target;
  return target instanceof Node ? composerForm.contains(target) : false;
}

function canHandleComposerPickerShortcut(
  event: globalThis.KeyboardEvent,
  composerForm: HTMLFormElement | null,
): boolean {
  if (!composerForm) return false;
  if (eventTargetsComposer(event, composerForm)) return true;
  const target = event.target;
  return (
    (target instanceof Element && target.closest(`[${MODEL_PICKER_POPUP_ATTRIBUTE}]`) !== null) ||
    target === document.body ||
    target === document.documentElement ||
    document.activeElement === document.body ||
    document.activeElement === document.documentElement
  );
}
interface ChatKeyboardShortcutsInput {
  onToggleDevicePanel: (() => void) | undefined;
  onToggleRightDock: (() => void) | undefined;
  onToggleDockTerminal: (() => void) | undefined;
  onSplitSurface: (() => void) | undefined;
  surfaceMode: "single" | "split";
  isFocusedPane: boolean;
  activeThreadId: ThreadId | null;
  hasLiveTurn: boolean;
  composerFormRef: RefObject<HTMLFormElement | null>;
  onInterruptFromStopControl: () => void;
  composerSubagentStripItems: ReturnType<typeof useChatWorkLog>["composerSubagentStripItems"];
  onBackgroundAllForegroundSubagentStripItems: () => Promise<void>;
  isVoiceRecording: ReturnType<typeof useComposerVoiceController>["isVoiceRecording"];
  isVoiceTranscribing: ReturnType<typeof useComposerVoiceController>["isVoiceTranscribing"];
  onVoiceRecordingEnter: () => void;
  isComposerApprovalState: boolean;
  terminalState: ReturnType<typeof useChatTerminalController>["terminalState"];
  terminalWorkspaceOpen: ReturnType<typeof useChatTerminalController>["terminalWorkspaceOpen"];
  terminalWorkspaceTerminalTabActive: ReturnType<
    typeof useChatTerminalController
  >["terminalWorkspaceTerminalTabActive"];
  terminalWorkspaceChatTabActive: ReturnType<
    typeof useChatTerminalController
  >["terminalWorkspaceChatTabActive"];
  keybindings: ResolvedKeybindingsConfig;
  toggleComposerFocus: () => void;
  shouldRenderChatPaneContent: boolean;
  setThreadFindOpen: Dispatch<SetStateAction<boolean>>;
  setThreadFindFocusNonce: Dispatch<SetStateAction<number>>;
  handleModelPickerOpenChange: (open: boolean) => void;
  scheduleComposerFocus: () => void;
  modelOptionsByProvider: ReturnType<typeof useChatProviderModels>["modelOptionsByProvider"];
  modelOptionsByProviderInstance: ReturnType<
    typeof useChatProviderModels
  >["modelOptionsByProviderInstance"];
  selectedProvider: ProviderKind;
  selectedProviderInstanceId: ProviderInstanceId;
  selectedModel: string;
  onProviderModelSelect: (
    provider: ProviderKind,
    model: ModelSlug,
    selectionOptions?: ComposerModelSelectionOptions,
  ) => Promise<void>;
  handleTraitsPickerOpenChange: (open: boolean) => void;
  cycleEffort: () => boolean;
  toggleTerminalVisibility: ReturnType<
    typeof useChatTerminalController
  >["toggleTerminalVisibility"];
  setTerminalOpen: ReturnType<typeof useChatTerminalController>["setTerminalOpen"];
  closeTerminal: ReturnType<typeof useChatTerminalController>["closeTerminal"];
  createTerminalFromShortcut: ReturnType<
    typeof useChatTerminalController
  >["createTerminalFromShortcut"];
  openNewFullWidthTerminal: ReturnType<
    typeof useChatTerminalController
  >["openNewFullWidthTerminal"];
  closeActiveWorkspaceView: ReturnType<
    typeof useChatTerminalController
  >["closeActiveWorkspaceView"];
  setTerminalWorkspaceTab: ReturnType<typeof useChatTerminalController>["setTerminalWorkspaceTab"];
  onCloseActiveThreadTab: () => boolean;
  onCloseDockTerminalPane: (paneId: string) => void;
  compactBottomTerminal?: boolean;
  confirmTerminalClose?: boolean;
  onToggleDiff: () => void;
  commitAndPushTriggerRef: RefObject<(() => void) | null>;
  showGitActions: boolean;
  isGitRepo: boolean;
  onToggleBrowser: () => void;
  copyThreadIdToClipboard: (threadId: string) => void;
  activeProject: Project | undefined;
  runProjectScript: ReturnType<typeof useChatProjectScripts>["runProjectScript"];
  activeThread: Thread | undefined;
}

export function useChatKeyboardShortcuts({
  onToggleDevicePanel,
  onToggleRightDock,
  onToggleDockTerminal,
  onSplitSurface,
  surfaceMode,
  isFocusedPane,
  activeThreadId,
  hasLiveTurn,
  composerFormRef,
  onInterruptFromStopControl,
  composerSubagentStripItems,
  onBackgroundAllForegroundSubagentStripItems,
  isVoiceRecording,
  isVoiceTranscribing,
  onVoiceRecordingEnter,
  isComposerApprovalState,
  terminalState,
  terminalWorkspaceOpen,
  terminalWorkspaceTerminalTabActive,
  terminalWorkspaceChatTabActive,
  keybindings,
  toggleComposerFocus,
  shouldRenderChatPaneContent,
  setThreadFindOpen,
  setThreadFindFocusNonce,
  handleModelPickerOpenChange,
  scheduleComposerFocus,
  modelOptionsByProvider,
  modelOptionsByProviderInstance,
  selectedProvider,
  selectedProviderInstanceId,
  selectedModel,
  onProviderModelSelect,
  handleTraitsPickerOpenChange,
  cycleEffort,
  toggleTerminalVisibility,
  setTerminalOpen,
  closeTerminal,
  createTerminalFromShortcut,
  openNewFullWidthTerminal,
  closeActiveWorkspaceView,
  setTerminalWorkspaceTab,
  onCloseActiveThreadTab,
  onCloseDockTerminalPane,
  compactBottomTerminal: compactBottomTerminalProp,
  confirmTerminalClose: confirmTerminalCloseProp,
  onToggleDiff,
  commitAndPushTriggerRef,
  showGitActions,
  isGitRepo,
  onToggleBrowser,
  copyThreadIdToClipboard,
  activeProject,
  runProjectScript,
  activeThread,
}: ChatKeyboardShortcutsInput) {
  const compactBottomTerminal = compactBottomTerminalProp ?? false;
  const confirmTerminalClose = confirmTerminalCloseProp ?? true;
  useEffect(() => {
    if (surfaceMode === "split" && !isFocusedPane) {
      return;
    }

    const handler = (event: globalThis.KeyboardEvent) => {
      if (!activeThreadId || event.defaultPrevented) return;
      // Mirror terminal interrupt semantics without stealing regular copy shortcuts.
      if (
        hasLiveTurn &&
        isMacNavigatorPlatform() &&
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "c" &&
        eventTargetsComposer(event, composerFormRef.current)
      ) {
        event.preventDefault();
        event.stopPropagation();
        onInterruptFromStopControl();
        return;
      }
      // Ctrl+B mirrors the native CLI: background all foreground running
      // subagents. Literal Ctrl on every platform, but stays out of the
      // terminal, where Ctrl+B is real shell input (readline cursor-back,
      // tmux prefix), and out of text-editing surfaces, where Ctrl+B is the
      // native macOS "move cursor back" binding. Silent no-op (event
      // untouched) when nothing qualifies.
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "b" &&
        !isTerminalFocused() &&
        !isEditableEventTarget(event) &&
        collectForegroundRunningSubagentStripItems(composerSubagentStripItems).length > 0
      ) {
        event.preventDefault();
        event.stopPropagation();
        void onBackgroundAllForegroundSubagentStripItems();
        return;
      }
      // Plain Enter while dictating finishes the voice note instead of sending
      // the typed draft around a still-running recording (or re-clicking a
      // focused recorder button). The caller decides whether to also send.
      if (
        isVoiceRecording &&
        event.key === "Enter" &&
        !event.isComposing &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !isTerminalFocused() &&
        canHandleComposerPickerShortcut(event, composerFormRef.current)
      ) {
        event.preventDefault();
        event.stopPropagation();
        onVoiceRecordingEnter();
        return;
      }
      const composerPickerShortcutActive =
        !isTerminalFocused() &&
        !isVoiceRecording &&
        !isVoiceTranscribing &&
        !isComposerApprovalState &&
        canHandleComposerPickerShortcut(event, composerFormRef.current);
      const shortcutContext = {
        composerFocus:
          eventTargetsComposer(event, composerFormRef.current) ||
          (event.target instanceof Element &&
            event.target.closest(`[${MODEL_PICKER_POPUP_ATTRIBUTE}]`) !== null),
        terminalFocus: isTerminalFocused(),
        terminalOpen: Boolean(terminalState.terminalOpen),
        // The code editor keeps Mod+S as save; the sidebar toggle must not claim it.
        editorFocus: isCodeEditorFocused(),
        terminalWorkspaceOpen,
        terminalWorkspaceTerminalOnly: terminalState.workspaceLayout === "terminal-only",
        terminalWorkspaceTerminalTabActive,
        terminalWorkspaceChatTabActive,
      };

      const command = resolveShortcutCommand(event, keybindings, {
        context: shortcutContext,
      });
      if (!command) {
        if (compactBottomTerminal) {
          // Universal VS Code / Linux backtick toggle (Ctrl+`) for the compact bottom terminal.
          if (
            event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !event.shiftKey &&
            (event.key === "`" || event.code === "Backquote")
          ) {
            event.preventDefault();
            event.stopPropagation();
            toggleTerminalVisibility();
            return;
          }
          // Familiar Linux/Windows terminal chords (Ctrl+Shift+T / Ctrl+Shift+W / Ctrl+Shift+Arrow)
          // when focus sits inside a compact bottom terminal tile.
          if (
            !isMacNavigatorPlatform() &&
            shortcutContext.terminalFocus &&
            event.ctrlKey &&
            event.shiftKey &&
            !event.altKey &&
            !event.metaKey
          ) {
            const bottomTile = focusedBottomTerminalPane(activeThreadId);
            if (bottomTile !== null) {
              const lowered = event.key.toLowerCase();
              if (lowered === "t") {
                event.preventDefault();
                event.stopPropagation();
                useBottomTerminalStore.getState().addTab(activeThreadId);
                return;
              }
              if (lowered === "w") {
                event.preventDefault();
                event.stopPropagation();
                void closeBottomTerminalPane({
                  hostThreadId: activeThreadId,
                  tabId: bottomTile.tabId,
                  paneId: bottomTile.paneId,
                  confirmationEnabled: confirmTerminalClose,
                });
                return;
              }
              const arrowDirection =
                lowered === "arrowleft"
                  ? "left"
                  : lowered === "arrowdown"
                    ? "down"
                    : lowered === "arrowup"
                      ? "up"
                      : lowered === "arrowright"
                        ? "right"
                        : null;
              if (arrowDirection !== null) {
                event.preventDefault();
                event.stopPropagation();
                useBottomTerminalStore
                  .getState()
                  .focusDirectionalPane(activeThreadId, arrowDirection);
                return;
              }
            }
          }
        }
        return;
      }

      if (command === "model.effort.next") {
        if (
          !shortcutContext.composerFocus ||
          isTerminalFocused() ||
          isVoiceRecording ||
          isVoiceTranscribing ||
          isComposerApprovalState ||
          event.isComposing
        )
          return;
        if (!cycleEffort()) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (command === "composer.focus.toggle") {
        if (isComposerApprovalState || isVoiceRecording || isVoiceTranscribing) return;
        event.preventDefault();
        event.stopPropagation();
        toggleComposerFocus();
        return;
      }

      if (command === "chat.find") {
        if (
          !shouldCaptureChatFindShortcut({
            shouldRenderChatPaneContent,
            terminalWorkspaceTerminalTabActive,
            inAppBrowserFocused: eventTargetsInAppBrowser(event.target),
          })
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        setThreadFindOpen(true);
        setThreadFindFocusNonce((current) => current + 1);
        return;
      }

      if (command === "modelPicker.toggle") {
        if (!composerPickerShortcutActive) return;
        event.preventDefault();
        event.stopPropagation();
        handleModelPickerOpenChange(true);
        scheduleComposerFocus();
        return;
      }

      if (command === "model.next" || command === "model.previous") {
        if (!composerPickerShortcutActive) return;
        event.preventDefault();
        event.stopPropagation();
        const direction = command === "model.next" ? "next" : "previous";
        const providerOptions =
          modelOptionsByProviderInstance[selectedProviderInstanceId] ??
          modelOptionsByProvider[selectedProvider] ??
          [];
        const nextSlug = resolveCycledModelSlug({
          currentModel: selectedModel,
          options: providerOptions,
          favoriteSlugs: readStarredModelSlugs(selectedProvider, selectedProviderInstanceId),
          direction,
        });
        if (!nextSlug) return;
        onProviderModelSelect(selectedProvider, nextSlug as ModelSlug, {
          instanceId: selectedProviderInstanceId,
        });
        return;
      }

      if (command === "traitsPicker.toggle") {
        if (!composerPickerShortcutActive) return;
        event.preventDefault();
        event.stopPropagation();
        handleTraitsPickerOpenChange(true);
        scheduleComposerFocus();
        return;
      }

      if (command === "terminal.toggle") {
        event.preventDefault();
        event.stopPropagation();
        toggleTerminalVisibility();
        return;
      }

      if (command === "terminal.close") {
        event.preventDefault();
        event.stopPropagation();
        const bottomTile = focusedBottomTerminalPane(activeThreadId);
        if (bottomTile !== null) {
          void closeBottomTerminalPane({
            hostThreadId: activeThreadId,
            tabId: bottomTile.tabId,
            paneId: bottomTile.paneId,
            confirmationEnabled: confirmTerminalClose,
          });
          return;
        }
        // A dock-terminal pane in the regular chat layout runs under the dock's
        // synthetic scope, so terminalOpen/activeTerminalId cannot reach it — the
        // focused element identifies which dock pane owns the keydown.
        const dockPaneId = focusedDockTerminalPaneId(activeThreadId);
        if (dockPaneId !== null) {
          void onCloseDockTerminalPane(dockPaneId);
          return;
        }
        if (!terminalState.terminalOpen) return;
        closeTerminal(terminalState.activeTerminalId);
        return;
      }

      if (command === "terminal.tile.splitRight" || command === "terminal.tile.splitDown") {
        if (!compactBottomTerminal || focusedBottomTerminalPane(activeThreadId) === null) return;
        event.preventDefault();
        event.stopPropagation();
        useBottomTerminalStore
          .getState()
          .splitFocusedPane(
            activeThreadId,
            command === "terminal.tile.splitRight" ? "horizontal" : "vertical",
          );
        return;
      }

      if (
        command === "terminal.tile.focusLeft" ||
        command === "terminal.tile.focusDown" ||
        command === "terminal.tile.focusUp" ||
        command === "terminal.tile.focusRight"
      ) {
        if (!compactBottomTerminal || focusedBottomTerminalPane(activeThreadId) === null) return;
        event.preventDefault();
        event.stopPropagation();
        const direction =
          command === "terminal.tile.focusLeft"
            ? "left"
            : command === "terminal.tile.focusDown"
              ? "down"
              : command === "terminal.tile.focusUp"
                ? "up"
                : "right";
        useBottomTerminalStore.getState().focusDirectionalPane(activeThreadId, direction);
        return;
      }

      if (
        command === "terminal.tile.resizeLeft" ||
        command === "terminal.tile.resizeDown" ||
        command === "terminal.tile.resizeUp" ||
        command === "terminal.tile.resizeRight"
      ) {
        if (!compactBottomTerminal || focusedBottomTerminalPane(activeThreadId) === null) return;
        event.preventDefault();
        event.stopPropagation();
        const direction =
          command === "terminal.tile.resizeLeft"
            ? "left"
            : command === "terminal.tile.resizeDown"
              ? "down"
              : command === "terminal.tile.resizeUp"
                ? "up"
                : "right";
        useBottomTerminalStore.getState().resizeFocusedPane(activeThreadId, direction);
        return;
      }

      if (command === "terminal.tile.zoom") {
        if (!compactBottomTerminal || focusedBottomTerminalPane(activeThreadId) === null) return;
        event.preventDefault();
        event.stopPropagation();
        useBottomTerminalStore.getState().toggleZoomFocusedPane(activeThreadId);
        return;
      }

      if (command === "terminal.tab.previous" || command === "terminal.tab.next") {
        if (!compactBottomTerminal || focusedBottomTerminalPane(activeThreadId) === null) return;
        event.preventDefault();
        event.stopPropagation();
        useBottomTerminalStore
          .getState()
          .cycleTab(activeThreadId, command === "terminal.tab.next" ? 1 : -1);
        return;
      }

      if (command === "terminal.new") {
        event.preventDefault();
        event.stopPropagation();
        createTerminalFromShortcut();
        return;
      }

      if (command === "terminal.workspace.newFullWidth") {
        event.preventDefault();
        event.stopPropagation();
        openNewFullWidthTerminal();
        return;
      }

      if (command === "terminal.workspace.closeActive") {
        event.preventDefault();
        event.stopPropagation();
        closeActiveWorkspaceView();
        return;
      }

      if (command === "terminal.workspace.terminal") {
        event.preventDefault();
        event.stopPropagation();
        if (!terminalWorkspaceOpen) return;
        setTerminalWorkspaceTab("terminal");
        return;
      }

      if (command === "terminal.workspace.chat") {
        event.preventDefault();
        event.stopPropagation();
        if (!terminalWorkspaceOpen) return;
        setTerminalWorkspaceTab("chat");
        return;
      }

      // Regular chat surface (no terminal focus, no workspace): Cmd/Ctrl+W must not
      // fall through to the window-close menu role — it closes the active thread tab.
      // When no tab strip is mounted (tabs hidden, split view, editor rail) or the strip
      // has no matching tab, leave the chord untouched instead of eating it.
      if (command === "threadTab.close") {
        if (!onCloseActiveThreadTab()) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (command === "diff.toggle") {
        event.preventDefault();
        event.stopPropagation();
        onToggleDiff();
        return;
      }

      if (command === "git.commitAndPush") {
        if (commitAndPushTriggerRef.current) {
          event.preventDefault();
          event.stopPropagation();
          commitAndPushTriggerRef.current();
          return;
        }
        // No registered trigger inside a git-enabled thread means the action just
        // isn't runnable right now (clean tree, behind upstream, action in flight)
        // — tell the user instead of eating the chord silently. Outside git threads
        // the chord falls through untouched.
        if (showGitActions && isGitRepo) {
          event.preventDefault();
          event.stopPropagation();
          toastManager.add({
            type: "info",
            title: "Nothing to commit or push.",
          });
        }
        return;
      }

      if (command === "browser.toggle") {
        event.preventDefault();
        event.stopPropagation();
        if (!isElectron) return;
        onToggleBrowser();
        return;
      }

      if (command === "device.toggle") {
        event.preventDefault();
        event.stopPropagation();
        // Unlike the browser this works in a plain tab, but only against a macOS
        // server; the surface leaves the handler unwired when it cannot host one.
        onToggleDevicePanel?.();
        return;
      }

      // Same action as the chat header's dock button. Surfaces without a dock to
      // toggle leave it unwired, and the chord passes through untouched.
      if (command === "rightDock.toggle") {
        if (!onToggleRightDock) return;
        event.preventDefault();
        event.stopPropagation();
        onToggleRightDock();
        return;
      }

      if (command === "rightDock.terminal") {
        if (!onToggleDockTerminal) return;
        event.preventDefault();
        event.stopPropagation();
        onToggleDockTerminal();
        return;
      }

      if (command === "chat.split") {
        event.preventDefault();
        event.stopPropagation();
        if (surfaceMode === "single" && onSplitSurface) {
          onSplitSurface();
        }
        return;
      }

      // The handler already bailed out when no thread is open, so the active thread id
      // is always the one the user is looking at (the focused pane when split).
      if (command === "thread.copyId") {
        event.preventDefault();
        event.stopPropagation();
        copyThreadIdToClipboard(activeThreadId);
        return;
      }

      const scriptId = projectScriptIdFromCommand(command);
      if (!scriptId || !activeProject) return;
      const script = activeProject.scripts.find((entry) => entry.id === scriptId);
      if (!script) return;
      event.preventDefault();
      event.stopPropagation();
      void runProjectScript(script);
    };
    window.addEventListener("keydown", handler, { capture: true });
    return () => window.removeEventListener("keydown", handler, { capture: true });
  }, [
    composerFormRef,
    setThreadFindOpen,
    setThreadFindFocusNonce,
    commitAndPushTriggerRef,
    activeProject,
    terminalState.terminalOpen,
    terminalState.activeTerminalId,
    terminalState.workspaceLayout,
    activeThreadId,
    closeTerminal,
    closeActiveWorkspaceView,
    createTerminalFromShortcut,
    setTerminalOpen,
    openNewFullWidthTerminal,
    runProjectScript,
    keybindings,
    terminalWorkspaceChatTabActive,
    terminalWorkspaceOpen,
    terminalWorkspaceTerminalTabActive,
    onToggleBrowser,
    onToggleDevicePanel,
    onToggleRightDock,
    onToggleDockTerminal,
    onToggleDiff,
    onInterruptFromStopControl,
    onSplitSurface,
    showGitActions,
    isGitRepo,
    composerSubagentStripItems,
    onBackgroundAllForegroundSubagentStripItems,
    isFocusedPane,
    hasLiveTurn,
    handleModelPickerOpenChange,
    handleTraitsPickerOpenChange,
    cycleEffort,
    shouldRenderChatPaneContent,
    isComposerApprovalState,
    isVoiceRecording,
    isVoiceTranscribing,
    onVoiceRecordingEnter,
    setTerminalWorkspaceTab,
    onCloseActiveThreadTab,
    onCloseDockTerminalPane,
    compactBottomTerminal,
    confirmTerminalClose,
    surfaceMode,
    scheduleComposerFocus,
    toggleComposerFocus,
    toggleTerminalVisibility,
    activeThread,
    selectedProvider,
    selectedProviderInstanceId,
    selectedModel,
    modelOptionsByProvider,
    modelOptionsByProviderInstance,
    onProviderModelSelect,
    copyThreadIdToClipboard,
  ]);
}
