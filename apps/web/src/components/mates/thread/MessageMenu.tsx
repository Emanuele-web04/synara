// FILE: MessageMenu.tsx
// Purpose: The right-click menu on a mate chat message, as in a messaging app: the five quick
//          reactions in a row (one already yours is taken back), then Reply and Copy. Copy takes
//          the text selected in that message, or the whole message when nothing in it is
//          selected; the right-click leaves the user's selection as it was (macOS Chrome would
//          otherwise select the word under the pointer).
// Layer: SynMate thread UI
// Exports: QUICK_REACTIONS, MessageMenu, useMessageMenu, selectedTextIn

import { useCallback, useMemo, useRef, useState, type MouseEvent } from "react";

import { copyTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useTranslation } from "~/i18n";
import { createClientPointMenuAnchor } from "~/lib/clientPointMenuAnchor";
import { CopyIcon, ReplyIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";

import { ComposerPickerMenuPopup } from "../../chat/ComposerPickerMenuPopup";
import {
  SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME,
  SIDEBAR_CONTEXT_MENU_PANEL_CLASS_NAME,
  SidebarContextMenuIcon,
} from "../../sidebarContextMenuStyles";
import { toastManager } from "../../ui/toast";
import { Menu, MenuGroup, MenuItem, MenuSeparator } from "../../ui/menu";

/** HoloBot's quick reactions (MessageRow's QUICK). */
export const QUICK_REACTIONS = ["👍", "👎", "❤️", "😂", "🎉"] as const;

/** The part of a selection `selectedTextIn` reads (a DOM `Selection`). */
export interface SelectionLike {
  readonly isCollapsed: boolean;
  readonly rangeCount: number;
  getRangeAt(index: number): { intersectsNode(node: Node): boolean };
  toString(): string;
}

/** The text selected in `root` (the selection reaches into it), or null when none is. */
export function selectedTextIn(root: Node, selection: SelectionLike | null): string | null {
  if (!selection || selection.isCollapsed) return null;
  for (let index = 0; index < selection.rangeCount; index += 1) {
    if (!selection.getRangeAt(index).intersectsNode(root)) continue;
    const text = selection.toString();
    return text.trim() ? text : null;
  }
  return null;
}

/** The message a right-click opened the menu on. */
export interface MessageMenuMessage {
  readonly messageId: string;
  /** Who wrote it, for Reply's quote ("yourself" or the mate's name). */
  readonly who: string;
  /** Its words; empty for a message of images only (no Reply or Copy then). */
  readonly words: string;
}

interface MessageMenuTarget extends MessageMenuMessage {
  readonly position: { readonly x: number; readonly y: number };
  /** The text selected in the message when it was right-clicked. */
  readonly selection: string | null;
}

/** What the press before a right-click saw: the selection, before the browser changes it. */
interface Press {
  readonly row: Element;
  readonly ranges: readonly Range[];
  readonly text: string | null;
}

export interface MessageMenuHandlers {
  readonly onMouseDown: (event: MouseEvent<HTMLElement>) => void;
  readonly open: (event: MouseEvent<HTMLElement>, message: MessageMenuMessage) => void;
}

/** The thread's one message menu: where it is open, and the handlers each message row takes. */
export function useMessageMenu() {
  const [target, setTarget] = useState<MessageMenuTarget | null>(null);
  const press = useRef<Press | null>(null);
  const handlers = useMemo<MessageMenuHandlers>(
    () => ({
      onMouseDown: (event) => {
        // Only a press that opens a context menu (a right press, or Control-click on a Mac).
        if (event.button !== 2 && !(event.button === 0 && event.ctrlKey)) return;
        const selection = window.getSelection();
        const ranges: Range[] = [];
        for (let index = 0; index < (selection?.rangeCount ?? 0); index += 1) {
          ranges.push(selection!.getRangeAt(index).cloneRange());
        }
        press.current = {
          row: event.currentTarget,
          ranges,
          text: selectedTextIn(event.currentTarget, selection),
        };
      },
      open: (event, message) => {
        const row = event.currentTarget;
        const pressed = press.current?.row === row ? press.current : null;
        press.current = null;
        // A right-click on an image keeps the native menu (Copy Image).
        if (event.target instanceof Element && event.target.closest("img")) return;
        event.preventDefault();
        const selection = window.getSelection();
        if (pressed && selection) {
          selection.removeAllRanges();
          for (const range of pressed.ranges) selection.addRange(range);
        }
        setTarget({
          ...message,
          position: { x: event.clientX, y: event.clientY },
          selection: pressed ? pressed.text : selectedTextIn(row, selection),
        });
      },
    }),
    [],
  );
  const close = useCallback(() => setTarget(null), []);
  return { target, close, handlers };
}

const EMOJI_ROW_CLASS_NAME =
  "flex items-center justify-between [--picker-option-min-h:2rem] [--picker-option-px:0px]";
const EMOJI_ITEM_CLASS_NAME = "size-8 justify-center text-ui-lg leading-none";

/** The menu itself, at the right-click: reactions, Reply, Copy. */
export function MessageMenu({
  target,
  yours,
  onReact,
  onReply,
  onClose,
}: {
  readonly target: MessageMenuTarget;
  /** The user's own emoji on the message. */
  readonly yours: readonly string[];
  /** Toggles one of the user's emoji; null where the host keeps no reactions. */
  readonly onReact: ((messageId: string, emoji: string, on: boolean) => void) | null;
  readonly onReply: (message: MessageMenuMessage) => void;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const anchor = useMemo(() => createClientPointMenuAnchor(target.position), [target.position]);
  const hasWords = target.words.trim().length > 0;
  const copy = () => {
    void copyTextToClipboard(target.selection ?? target.words).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: t("mates:copyFailed"),
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    });
  };
  return (
    <Menu open onOpenChange={(open) => !open && onClose()}>
      <ComposerPickerMenuPopup
        anchor={anchor}
        align="start"
        side="bottom"
        sideOffset={0}
        className={SIDEBAR_CONTEXT_MENU_PANEL_CLASS_NAME}
      >
        {onReact ? (
          <MenuGroup aria-label={t("mates:react")} className={EMOJI_ROW_CLASS_NAME}>
            {QUICK_REACTIONS.map((emoji) => {
              const on = yours.includes(emoji);
              return (
                <MenuItem
                  key={emoji}
                  aria-label={
                    on ? t("mates:takeBackReaction", { emoji }) : t("mates:reactWith", { emoji })
                  }
                  className={cn(
                    EMOJI_ITEM_CLASS_NAME,
                    on && "bg-[var(--color-background-button-secondary-hover)]",
                  )}
                  onClick={() => onReact(target.messageId, emoji, !on)}
                >
                  {emoji}
                </MenuItem>
              );
            })}
          </MenuGroup>
        ) : null}
        {onReact && hasWords ? <MenuSeparator /> : null}
        {hasWords ? (
          <MenuGroup>
            <MenuItem
              className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
              onClick={() => onReply(target)}
            >
              <SidebarContextMenuIcon icon={ReplyIcon} />
              <span>{t("mates:reply")}</span>
            </MenuItem>
            <MenuItem className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME} onClick={copy}>
              <SidebarContextMenuIcon icon={CopyIcon} />
              <span>{t("mates:copy")}</span>
            </MenuItem>
          </MenuGroup>
        ) : null}
      </ComposerPickerMenuPopup>
    </Menu>
  );
}
