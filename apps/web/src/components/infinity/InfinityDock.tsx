import type { ThreadId } from "@synara/contracts";
import { memo, useState, type ReactNode } from "react";

import { type InfinityDesktop } from "~/infinity.logic";
import { infinityShortcutLabel } from "~/infinityShortcuts";
import { useInfinityStore } from "~/infinityStore";
import { isImeComposingKeyEvent } from "~/lib/keyboardEvents";
import { useTranslation } from "~/i18n";
import { disclosureFadeClassName } from "~/lib/disclosureMotion";
import {
  AlignHorizontalCenterIcon,
  ComposerSendArrowIcon,
  LayoutAlignRightIcon,
  LayoutRightIcon,
  NewThreadIcon,
} from "~/lib/icons";
import { cn } from "~/lib/utils";
import { FLOATING_TOOLBAR_CLASS_NAME } from "../canvas/editor/CanvasToolbar";
import { COMPOSER_ACTION_CIRCLE_CLASS_NAME } from "../chat/composerPickerStyles";
import { resolveActivityPriorityTier } from "../SidebarActivityView.logic";
import { Button } from "../ui/button";
import { ControlTooltip, InfinityZoomControls } from "./InfinityControls";
import type { InfinityCameraApi } from "./useInfinityCamera";
import { useInfinityPaneThread, useInfinityStatusPill } from "./useInfinityThreads";

/** The dock's width with its field (it is centred): a corner control beside it needs this much. */
export const INFINITY_DOCK_WIDTH_PX = 540;

const DOCK_SEPARATOR = <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />;

/** A pressed dock button, like the active desktop's chip in the top bar. */
const DOCK_PRESSED_CLASS_NAME =
  "bg-[var(--color-background-button-secondary)] text-[var(--color-text-foreground)]";

/** No pane: hooks keyed by a thread still run, on a thread that never exists. */
const NO_THREAD = "" as ThreadId;

/** An icon button of the dock, named (with its shortcut) by its tooltip. */
function DockButton({
  label,
  shortcut,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string | null | undefined;
  /** A toggle shows its state; a plain button leaves it out. */
  pressed?: boolean | undefined;
  disabled?: boolean | undefined;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <ControlTooltip
      label={label}
      shortcut={shortcut}
      side="top"
      trigger={
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
          className={cn("rounded-full", pressed && DOCK_PRESSED_CLASS_NAME)}
          onClick={onClick}
        >
          {children}
        </Button>
      }
    />
  );
}

/**
 * The dock's field: a line for the selected pane's chat, named in its placeholder, sent through
 * that chat's own composer (as its Send would, after any draft there); on an empty desktop, the
 * first message of a new chat. Send shows once there is text, Stop while that chat works.
 */
function DockField({
  pending,
  threadId,
  onSend,
  onStop,
  onNewChat,
  onLeave,
}: {
  /** The selected pane's thread; null on an empty desktop. */
  threadId: ThreadId | null;
  onSend: (text: string) => void;
  onStop: () => void;
  pending: boolean;
  onNewChat: (text: string) => void;
  /** Esc: back to the canvas. */
  onLeave: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const thread = useInfinityPaneThread(threadId ?? NO_THREAD);
  const pill = useInfinityStatusPill(threadId ?? NO_THREAD);
  const unavailable = threadId !== null && thread.kind === "missing";
  const working = threadId !== null && resolveActivityPriorityTier(pill) === "working";
  const label =
    threadId === null
      ? t("workspace:infinityNewChatField")
      : t("workspace:infinityReplyIn", {
          value0: thread.kind === "missing" ? t("workspace:infinityPaneUnavailable") : thread.title,
        });
  const canSend = text.trim().length > 0 && !unavailable && !pending;
  const send = () => {
    if (!canSend) return;
    // A successful creation replaces the field. Keep the text for retry if it fails.
    if (threadId === null) return onNewChat(text.trim());
    onSend(text.trim());
    setText("");
  };
  return (
    <div
      data-infinity-dock-field=""
      // It takes the squeeze first as the canvas narrows (the inspector open), then hides; on
      // an empty desktop it is the way in, so it stays.
      className={cn(
        "flex h-8 w-60 min-w-28 shrink-[100] items-center gap-1 rounded-full ps-3 pe-0.5",
        "bg-[var(--color-background-button-secondary)]/50",
        "focus-within:ring-1 focus-within:ring-[color:var(--color-border-focus)]",
        threadId !== null && "@max-[32rem]:hidden",
      )}
    >
      <input
        type="text"
        value={text}
        placeholder={label}
        aria-label={label}
        disabled={unavailable || pending}
        // The global `input` reset is monospace and unlayered, so a Tailwind font utility loses
        // to it; `font-system-ui` (index.css) is the app's own UI-font class for this.
        className="font-system-ui min-w-0 flex-1 bg-transparent text-ui text-foreground outline-none placeholder:text-muted-foreground/70"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposingKeyEvent(event.nativeEvent)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            send();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.blur();
            onLeave();
          }
        }}
      />
      {working && threadId !== null && !canSend ? (
        // The composer's Stop.
        <Button
          type="button"
          variant="prominent"
          size="icon-xs"
          className={COMPOSER_ACTION_CIRCLE_CLASS_NAME}
          aria-label={t("chat:stopGeneration_ariaLabel")}
          title={t("chat:stopGeneration_title")}
          onClick={onStop}
        >
          <span aria-hidden="true" className="block size-2 rounded-[1px] bg-current" />
        </Button>
      ) : canSend ? (
        // The composer's Send.
        <Button
          type="button"
          variant="prominent"
          size="icon-xs"
          className={COMPOSER_ACTION_CIRCLE_CLASS_NAME}
          aria-label={t("chat:composer_sendMessage")}
          onClick={send}
        >
          <ComposerSendArrowIcon aria-hidden="true" className="size-5 shrink-0 translate-y-px" />
        </Button>
      ) : null}
    </div>
  );
}

export const InfinityDock = memo(function InfinityDock({
  desktop,
  camera,
  hidden,
  newChatPending,
  newChatShortcut,
  onNewChat,
  onSend,
  onStop,
  onLeave,
  inspectorOpen,
  onToggleInspector,
}: {
  desktop: InfinityDesktop;
  camera: InfinityCameraApi;
  /** A pane is full screen: the dock fades out of its way. */
  hidden: boolean;
  newChatPending: boolean;
  newChatShortcut: string | null;
  /** A new pane; with `firstMessage` (the empty desktop's field), that chat's first message. */
  onNewChat: (firstMessage?: string) => void;
  onStop: (paneId: string, threadId: ThreadId) => void;
  onSend: (paneId: string, threadId: ThreadId, text: string) => void;
  /** Esc in the field: back to the canvas. */
  onLeave: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
}) {
  const { t } = useTranslation();
  const centered = useInfinityStore((state) => state.centered);
  const setCentered = useInfinityStore((state) => state.setCentered);
  const inspectorLabel = inspectorOpen ? t("chat:closeRightSidebar") : t("chat:openRightSidebar");
  const focused = desktop.panes.find((pane) => pane.id === desktop.focusedPaneId) ?? null;
  return (
    <div
      data-infinity-dock=""
      aria-hidden={hidden || undefined}
      inert={hidden}
      className={disclosureFadeClassName(
        !hidden,
        // A size container: the field gives way by the canvas's width, not the window's.
        "pointer-events-none absolute inset-x-2 bottom-2.5 z-20 flex justify-center @container [[data-canvas-dragging]_&]:opacity-0",
      )}
    >
      <div
        role="toolbar"
        aria-orientation="horizontal"
        aria-label={t("workspace:infinityPaneTools")}
        className={cn(FLOATING_TOOLBAR_CLASS_NAME, "gap-1 rounded-full p-1")}
      >
        <DockButton
          label={t("chat:sections_newThread")}
          shortcut={newChatShortcut}
          disabled={newChatPending}
          onClick={() => onNewChat()}
        >
          <NewThreadIcon />
        </DockButton>
        <DockButton
          label={t("workspace:infinityCentered")}
          shortcut={infinityShortcutLabel("centered")}
          pressed={centered}
          onClick={() => setCentered(!centered)}
        >
          <AlignHorizontalCenterIcon />
        </DockButton>
        <DockButton
          label={inspectorLabel}
          pressed={inspectorOpen}
          disabled={desktop.focusedPaneId === null}
          onClick={onToggleInspector}
        >
          {inspectorOpen ? <LayoutRightIcon /> : <LayoutAlignRightIcon />}
        </DockButton>
        {DOCK_SEPARATOR}
        <DockField
          // A new target starts with an empty field.
          key={focused?.threadId ?? desktop.id}
          pending={!focused && newChatPending}
          onStop={() => {
            if (focused) onStop(focused.id, focused.threadId);
          }}
          threadId={focused?.threadId ?? null}
          onSend={(text) => {
            if (focused) onSend(focused.id, focused.threadId, text);
          }}
          onNewChat={(text) => onNewChat(text)}
          onLeave={onLeave}
        />
        {DOCK_SEPARATOR}
        <InfinityZoomControls camera={camera} desktop={desktop} />
      </div>
    </div>
  );
});
