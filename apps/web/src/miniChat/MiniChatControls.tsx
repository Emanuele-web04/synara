import type { Mate, ProviderKind, ThreadId } from "@synara/contracts";

import { APP_DISPLAY_NAME } from "../branding";
import { ComposerPickerMenuPopup } from "../components/chat/ComposerPickerMenuPopup";
import { Button } from "../components/ui/button";
import { IconButton } from "../components/ui/icon-button";
import { Menu, MenuItem, MenuTrigger } from "../components/ui/menu";
import { useDesktopNotchIsland } from "../hooks/useDesktopNotchIsland";
import { useTranslation } from "../i18n";
import {
  ArrowUpRightIcon,
  ChevronUpIcon,
  EllipsisIcon,
  MinusIcon,
  ScreenshotIcon,
  WindowIcon,
  XIcon,
} from "../lib/icons";
import { cn } from "../lib/utils";
import { MINI_CHAT_PRESS_CLASS } from "./miniChatMotion";
import { QuickChatMark } from "./MiniChatSwitcher";

// Solid, since the chat scrolls behind them.
const CONTROL_CLASS =
  "rounded-full bg-[color-mix(in_oklab,var(--foreground)_10%,var(--background))] hover:bg-[color-mix(in_oklab,var(--foreground)_16%,var(--background))]";
const ROUND_CLASS = `size-7 sm:size-7 ${CONTROL_CLASS} ${MINI_CHAT_PRESS_CLASS}`;

/** Close, who this is, and the rest, floating over the chat instead of a title bar. */
export default function MiniChatControls({
  threadId,
  mate,
  name,
  provider,
  switching,
  onSwitch,
  onFold,
  onPoint,
  onTuck,
  onClosed,
}: {
  threadId: ThreadId;
  mate: Mate | null;
  name: string;
  provider: ProviderKind | null;
  switching: boolean;
  onSwitch: () => void;
  onFold: () => void;
  onPoint: (() => void) | null;
  onTuck: (() => void) | null;
  onClosed: () => void;
}) {
  const { t } = useTranslation();
  const bridge = window.desktopBridge?.miniChat;
  // The island is a Synara Alto feature; the mini chat is not. Offer it only where it runs.
  const island = useDesktopNotchIsland().state;
  const canDock = island !== null && island.supported && island.enabled && island.entitled;
  const actions = [
    onPoint && { label: t("chat:miniChatPoint"), icon: ScreenshotIcon, run: onPoint },
    // A mate has a face to leave at the screen edge; any other chat goes to the notch.
    mate && onTuck && { label: t("chat:miniChatHideAtEdge"), icon: MinusIcon, run: onTuck },
    !mate &&
      canDock && {
        label: t("chat:miniChatDockInNotch"),
        icon: WindowIcon,
        run: () => {
          bridge?.dockChat(threadId);
          onClosed();
        },
      },
    {
      label: t("chat:miniChatOpenInApp", { app: APP_DISPLAY_NAME }),
      icon: ArrowUpRightIcon,
      run: () => bridge?.openThreadInApp(threadId),
    },
  ].filter((action) => !!action);
  return (
    <div
      data-mini-chat-controls=""
      className="drag-region absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 p-2.5"
    >
      {/* As wide as the two on the other side, so the name sits in the middle. */}
      <div data-mini-chat-fades="" className="flex w-[62px]">
        <IconButton
          size="icon-xs"
          variant="ghost"
          className={ROUND_CLASS}
          label={t("common:app_close")}
          onClick={onClosed}
        >
          <XIcon className="size-3.5" />
        </IconButton>
      </div>
      <Button
        variant="ghost"
        size="sm"
        data-quick-chat-switch=""
        className={cn(
          "h-7 min-w-0 gap-1.5 ps-1.5 pe-3 text-ui font-semibold sm:h-7",
          CONTROL_CLASS,
          MINI_CHAT_PRESS_CLASS,
        )}
        aria-expanded={switching}
        title={t("chat:quickChatChoose", { name })}
        onClick={onSwitch}
      >
        <QuickChatMark mate={mate} provider={provider} size={18} />
        <span data-mini-chat-fades="" className="truncate">
          {name}
        </span>
      </Button>
      <div data-mini-chat-fades="" className="flex gap-1.5">
        <IconButton
          size="icon-xs"
          variant="ghost"
          className={ROUND_CLASS}
          label={t("chat:quickChatFold")}
          title={t("chat:quickChatFoldHint")}
          onClick={onFold}
        >
          <ChevronUpIcon className="size-3.5" />
        </IconButton>
        <Menu>
          <MenuTrigger
            render={
              <IconButton
                size="icon-xs"
                variant="ghost"
                className={ROUND_CLASS}
                label={t("common:more")}
              >
                <EllipsisIcon className="size-3.5" />
              </IconButton>
            }
          />
          <ComposerPickerMenuPopup align="end" side="bottom">
            {actions.map(({ label, icon: Icon, run }) => (
              <MenuItem key={label} onClick={run}>
                <Icon className="size-3.5" />
                {label}
              </MenuItem>
            ))}
          </ComposerPickerMenuPopup>
        </Menu>
      </div>
    </div>
  );
}
