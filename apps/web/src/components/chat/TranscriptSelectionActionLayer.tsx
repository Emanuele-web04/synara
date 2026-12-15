// FILE: TranscriptSelectionActionLayer.tsx
// Purpose: Renders the transcript selection floating action from controller state.
// Layer: Chat transcript interaction UI

import type { ThreadEnvironmentMode } from "@synara/contracts";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";

import { toastManager } from "../ui/toast";
import type { TranscriptAssistantSelection } from "./chatSelectionActions";
import { SelectionNewChatComposer } from "./SelectionNewChatComposer";

import { type PendingTranscriptSelectionAction } from "./useTranscriptAssistantSelectionAction";
import { TranscriptSelectionAction } from "./TranscriptSelectionAction";
import { useTranslation } from "~/i18n";
import { useHostWindow } from "~/lib/hostWindow";

interface TranscriptSelectionActionLayerProps {
  action: PendingTranscriptSelectionAction | null;
  defaultEnvMode: ThreadEnvironmentMode;
  canUseWorktree: boolean;
  canAddToSide: boolean;
  onDismiss: () => void;
  onAddToChat: () => void;
  onAddToSide: (selection: TranscriptAssistantSelection) => Promise<void>;
  onNewChat: (
    selection: TranscriptAssistantSelection,
    prompt: string,
    envMode: ThreadEnvironmentMode,
    intent: "send" | "compose",
  ) => Promise<void>;
}

export function TranscriptSelectionActionLayer(props: TranscriptSelectionActionLayerProps) {
  const { t } = useTranslation();

  const [composerAction, setComposerAction] = useState<PendingTranscriptSelectionAction | null>(
    null,
  );
  const [sideBusy, setSideBusy] = useState(false);
  const sideInFlightRef = useRef(false);
  // A chat can render in a pop-out window: its selection and popups live in that window.
  const hostWindow = useHostWindow();

  if (composerAction) {
    return createPortal(
      <SelectionNewChatComposer
        action={composerAction}
        defaultEnvMode={props.defaultEnvMode}
        canUseWorktree={props.canUseWorktree}
        onSend={(prompt, envMode) =>
          props.onNewChat(composerAction.selection, prompt, envMode, "send")
        }
        onOpenInChat={(prompt, envMode) =>
          props.onNewChat(composerAction.selection, prompt, envMode, "compose")
        }
        onClose={() => setComposerAction(null)}
      />,
      hostWindow.document.body,
    );
  }
  const action = props.action;
  if (!action) return null;

  return createPortal(
    <TranscriptSelectionAction
      left={action.left}
      top={action.top}
      placement={action.placement}
      onAddToChat={props.onAddToChat}
      disabled={sideBusy}
      sideDisabled={!props.canAddToSide}
      onAddToSide={() => {
        if (sideInFlightRef.current) return;
        sideInFlightRef.current = true;
        setSideBusy(true);
        void props
          .onAddToSide(action.selection)
          .then(() => {
            props.onDismiss();
            hostWindow.getSelection()?.removeAllRanges();
          })
          .catch((error: unknown) => {
            toastManager.add({
              type: "error",
              title: t("chat:couldNotAddSelectionToSide"),
              description: error instanceof Error ? error.message : t("chat:tryAgain"),
            });
          })
          .finally(() => {
            sideInFlightRef.current = false;
            setSideBusy(false);
          });
      }}
      onAddToNewChat={() => {
        setComposerAction(action);
        props.onDismiss();
        hostWindow.getSelection()?.removeAllRanges();
      }}
    />,
    hostWindow.document.body,
  );
}
