import type { ThreadId } from "@synara/contracts";
import { memo, type PointerEvent as ReactPointerEvent } from "react";

import { useTranslation } from "~/i18n";
import { Translation } from "~/i18n/Translation";
import { FolderIcon, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { ProviderIcon } from "../ProviderIcon";
import {
  CHAT_BACKGROUND_CLASS_NAME,
  CHAT_COLUMN_FRAME_CLASS_NAME,
  CHAT_COLUMN_GUTTER_CLASS_NAME,
  COMPOSER_INPUT_SHELL_CLASS_NAME,
  COMPOSER_INPUT_SURFACE_CLASS_NAME,
  COMPOSER_TOOLBAR_TRIGGER_TEXT_CLASS_NAME,
} from "../chat/composerPickerStyles";
import {
  CHAT_SURFACE_HEADER_ROW_CLASS_NAME,
  ChatHeaderIconButton,
} from "../chat/chatHeaderControls";
import { EmptyChatHero } from "../chat/EmptyChatHero";
import {
  USER_MESSAGE_BUBBLE_RADIUS_CLASS_NAME,
  USER_MESSAGE_BUBBLE_SHELL_CHROME_CLASS_NAME,
} from "../chat/chatTypography";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ChatHeaderProjectCrumb } from "../chat/ChatHeader";
import { InfinityPaneStatus } from "./InfinityPaneStatus";
import { InfinityWorkingChildren } from "./InfinityWorkingChildren";
import {
  useInfinityPaneLanding,
  useInfinityPaneProjectCrumb,
  useInfinityPaneThread,
  useInfinityRecentMessages,
  useInfinityStatusPill,
  type InfinityRecentMessage,
} from "./useInfinityThreads";

/** One line of greeked text: a rounded bar about a line of chat text tall. */
function GreekLine({ className }: { className?: string }) {
  return <span aria-hidden className={cn("block h-[0.7em] rounded-full", className)} />;
}

/** A message's lines as bars, sized from its length so the copy keeps its rhythm. */
function GreekText({ text, tone }: { text: string; tone: string }) {
  const lines = Math.max(1, Math.min(5, Math.ceil(text.length / 60)));
  return (
    <span className="flex w-full flex-col gap-[0.55em] py-[0.3em]">
      {Array.from({ length: lines }, (_, index) => (
        <GreekLine
          key={index}
          className={cn(tone, index === lines - 1 && lines > 1 ? "w-2/3" : "w-full")}
        />
      ))}
    </span>
  );
}

function StaticMessage({ message, greek }: { message: InfinityRecentMessage; greek: boolean }) {
  const { text } = message;
  if (message.role === "user") {
    return (
      <div
        className={cn(
          "max-w-[85%] min-w-0 self-end bg-[var(--app-user-message-background)] text-chat text-foreground",
          greek ? "w-2/3" : "w-max",
          USER_MESSAGE_BUBBLE_RADIUS_CLASS_NAME,
          USER_MESSAGE_BUBBLE_SHELL_CHROME_CLASS_NAME,
        )}
      >
        {greek ? (
          <GreekText text={text} tone="bg-foreground/25" />
        ) : (
          <p className="line-clamp-3 leading-relaxed break-words whitespace-pre-wrap">{text}</p>
        )}
      </div>
    );
  }
  return (
    <div className="min-w-0 text-chat text-foreground">
      {greek ? (
        <GreekText text={text} tone="bg-foreground/15" />
      ) : (
        <p className="line-clamp-6 leading-relaxed break-words">{text}</p>
      )}
    </div>
  );
}

/**
 * The composer's look: the grey tray holding the input card, with the empty landing's project
 * strip on top for an unsent draft. A shell only: pressing it brings the real composer.
 */
function StaticComposer({
  title,
  placeholder,
  landing,
  greek,
  onPress,
}: {
  title: string;
  placeholder: string;
  /** The empty landing's strip: "Work in a project" or the draft's project. */
  landing: string | null;
  greek: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  return (
    // Marked like a live composer's slot: the focused pane's outline takes the accent.
    <div data-chat-composer-slot="" className={cn("shrink-0 pb-3", CHAT_COLUMN_GUTTER_CLASS_NAME)}>
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("workspace:infinityReplyIn", { value0: title })}
        data-composer-tray=""
        className={cn(COMPOSER_INPUT_SHELL_CLASS_NAME, "block w-full text-start outline-none")}
        // On press, not click: the live chat replaces this copy before a click would land.
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          onPress();
        }}
      >
        {landing ? (
          <span className="flex min-h-7 items-center px-1 pt-0.5 pb-1">
            <span
              className={cn(
                "inline-flex min-w-0 items-center gap-2 rounded-full px-2.5 py-1",
                COMPOSER_TOOLBAR_TRIGGER_TEXT_CLASS_NAME,
              )}
            >
              <FolderIcon className="size-3.5 shrink-0" />
              {greek ? (
                <GreekLine className="w-16 bg-foreground/20" />
              ) : (
                <span className="min-w-0 truncate">{landing}</span>
              )}
            </span>
          </span>
        ) : null}
        <span
          className={cn(
            COMPOSER_INPUT_SURFACE_CLASS_NAME,
            "flex h-24 w-full items-start px-3.5 py-3 text-chat text-muted-foreground/70",
          )}
        >
          {greek ? (
            <GreekLine className="w-1/3 bg-foreground/12" />
          ) : (
            <span className="truncate">{placeholder}</span>
          )}
        </span>
      </button>
    </div>
  );
}

export const InfinityStaticPane = memo(function InfinityStaticPane({
  threadId,
  greek,
  onHeaderPointerDown,
  onComposerPress,
  onClose,
}: {
  threadId: ThreadId;
  /** Lines instead of glyphs: the zoom puts chat text under a few screen pixels. */
  greek: boolean;
  /** Dragging the header moves the pane, like the live chat's header. */
  onHeaderPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  /** The composer's shell: the pane goes live with the caret in its real composer. */
  onComposerPress: () => void;
  /** Takes the pane off the desktop (the chat itself stays), as the live header's close. */
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const thread = useInfinityPaneThread(threadId);
  const status = useInfinityStatusPill(threadId);
  const messages = useInfinityRecentMessages(threadId);
  const landing = useInfinityPaneLanding(thread.kind === "missing" ? null : thread.projectId);
  const crumb = useInfinityPaneProjectCrumb(thread.kind === "missing" ? null : thread.projectId);
  const title = thread.kind === "missing" ? t("workspace:infinityPaneUnavailable") : thread.title;
  // An unsent draft is the empty landing, as the live chat shows it.
  const empty = thread.kind === "draft" && messages.length === 0;
  const working = status?.label === "Working" || status?.label === "Connecting";
  return (
    <div
      data-infinity-static-pane=""
      className={cn(
        // The copy sits on an opaque pane: the composer's backdrop blur would cost a layer per
        // pane and show nothing, so it is switched off here.
        "flex min-h-0 min-w-0 flex-1 flex-col text-foreground select-none [--composer-glass-filter:none]",
        CHAT_BACKGROUND_CLASS_NAME,
      )}
    >
      <header
        className={cn(
          CHAT_SURFACE_HEADER_ROW_CLASS_NAME,
          "cursor-grab gap-2 px-3 active:cursor-grabbing",
        )}
        onPointerDown={onHeaderPointerDown}
      >
        {thread.kind === "missing" ? null : (
          <ProviderIcon provider={thread.provider} className="size-4 shrink-0" />
        )}
        {greek ? (
          <span className="flex min-w-0 flex-1 text-ui">
            <GreekLine className="w-1/2 bg-foreground/25" />
          </span>
        ) : (
          // The live header's title row: the project, the title, the status beside it.
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {crumb ? <ChatHeaderProjectCrumb crumb={crumb} /> : null}
            <span className="min-w-0 truncate font-system-ui text-ui text-foreground">{title}</span>
            <InfinityPaneStatus threadId={threadId} />
          </span>
        )}
        <InfinityWorkingChildren threadId={threadId} />
        <Tooltip>
          <TooltipTrigger
            render={
              <ChatHeaderIconButton
                type="button"
                tone="surface"
                label={t("chat:closeChat")}
                // Shown on hover like the live pane's header controls; always for a chat that
                // is gone, the one thing left to do with its pane.
                className={cn(
                  thread.kind !== "missing" &&
                    "opacity-0 group-hover/infinity-pane:opacity-100 focus-visible:opacity-100",
                )}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onClose();
                }}
              >
                <XIcon className="size-4" />
              </ChatHeaderIconButton>
            }
          />
          <TooltipPopup side="bottom">{t("chat:closeChat")}</TooltipPopup>
        </Tooltip>
      </header>
      {empty ? (
        <div
          className={cn(
            "flex min-h-0 flex-1 items-center justify-center overflow-hidden",
            CHAT_COLUMN_GUTTER_CLASS_NAME,
          )}
        >
          <EmptyChatHero
            className={CHAT_COLUMN_FRAME_CLASS_NAME}
            heading={
              landing.container ? (
                t("chat:emptyState_whatToWorkOn")
              ) : (
                <Translation
                  message="chat:emptyLandingProjectHeading"
                  components={{
                    project: (
                      <span className="text-inherit">
                        {landing.projectName ?? t("chat:emptyState_thisFolder")}
                      </span>
                    ),
                  }}
                />
              )
            }
          />
        </div>
      ) : (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col justify-end gap-4 overflow-hidden py-4",
            CHAT_COLUMN_GUTTER_CLASS_NAME,
          )}
        >
          {messages.map((message) => (
            <StaticMessage key={message.id} message={message} greek={greek} />
          ))}
        </div>
      )}
      {thread.kind === "missing" ? null : (
        <StaticComposer
          title={title}
          // The live composer's placeholder: a follow-up while a turn runs, else the idle ask.
          placeholder={working ? t("chat:placeholder_followUp") : t("chat:doAnythingInSynara")}
          landing={
            !empty
              ? null
              : landing.container
                ? t("workspace:projectPicker_workInProject")
                : landing.projectName
          }
          greek={greek}
          onPress={onComposerPress}
        />
      )}
    </div>
  );
});
