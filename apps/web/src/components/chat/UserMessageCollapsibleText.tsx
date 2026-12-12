// FILE: UserMessageCollapsibleText.tsx
// Purpose: Show more/less for long user messages: a visual max-height clamp (with a fade
//          mask) around the fully rendered message instead of a character slice. Shared by the
//          chat transcript and the SynMate thread's bubbles.
// Layer: Web chat presentation component
// Exports: UserMessageCollapsibleText

import {
  memo,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { DisclosureChevron } from "../ui/DisclosureChevron";

import {
  USER_MESSAGE_BUBBLE_MULTILINE_RADIUS_CLASS_NAME,
  USER_MESSAGE_BUBBLE_RADIUS_CLASS_NAME,
} from "./chatTypography";
import {
  USER_MESSAGE_COLLAPSED_FADE_LINES,
  USER_MESSAGE_COLLAPSED_MAX_LINES,
  isMultiLineUserMessageHeight,
  userMessageLikelyOverflows,
  userMessageLikelySingleLine,
} from "./userMessageCollapse";
import { observeUserMessageOverflow } from "./userMessageOverflowObserver";

export const UserMessageCollapsibleText = memo(function UserMessageCollapsibleText(props: {
  text: string;
  expanded: boolean;
  /** The rendered text's line height, which sets the clamp (12 lines) and its fade. */
  lineHeightPx: number;
  onToggle: () => void;
  children: ReactNode;
  /**
   * The chat's bubble around the text. Its corners follow the measured text: a capsule
   * while the message fits on one line, softer squircle corners once it wraps.
   */
  bubble?: {
    className: string;
    /** The chat's find anchor; unset for bubbles find does not search. */
    findDocumentId?: string | undefined;
    style?: CSSProperties | undefined;
    /** Drawn inside the bubble above the text (a SynMate reply's quote). */
    header?: ReactNode;
  };
  /** False for text that is never clamped (a mate's reply): no Show more, only the
   * bubble's shape. */
  collapsible?: boolean;
  /** The toggle's look; the chat's muted link when unset. */
  toggleClassName?: string;
  toggleStyle?: CSSProperties;
}) {
  const { t } = useTranslation();

  const contentRef = useRef<HTMLDivElement>(null);
  const contentId = useId();
  const [overflowing, setOverflowing] = useState(() => userMessageLikelyOverflows(props.text));
  const [multiLine, setMultiLine] = useState(() => !userMessageLikelySingleLine(props.text));
  const collapsed = props.collapsible !== false && !props.expanded;
  const { lineHeightPx } = props;
  const tracksShape = props.bubble !== undefined;

  const clampHeightPx = USER_MESSAGE_COLLAPSED_MAX_LINES * lineHeightPx;
  const fadeStartPx = clampHeightPx - USER_MESSAGE_COLLAPSED_FADE_LINES * lineHeightPx;
  const clamped = collapsed && overflowing;

  // Observe the natural content inside the clamp. ResizeObserver reports its
  // height after layout, including wrapping/font changes, so mounting recycled
  // transcript rows never forces layout with scrollHeight/clientHeight reads.
  // A bubble keeps observing while expanded so its shape follows wrapping changes.
  useEffect(() => {
    const element = contentRef.current;
    if (!element || (!collapsed && !tracksShape)) return;
    return observeUserMessageOverflow(element, (contentHeight) => {
      if (tracksShape) setMultiLine(isMultiLineUserMessageHeight(contentHeight, lineHeightPx));
      if (collapsed) setOverflowing(contentHeight - clampHeightPx > 1);
    });
  }, [collapsed, clampHeightPx, lineHeightPx, tracksShape, props.text]);

  const body = (
    <>
      <div
        id={contentId}
        data-user-message-clamp={clamped ? "true" : "false"}
        className={cn("min-w-0", collapsed && "overflow-hidden")}
        style={
          collapsed
            ? {
                maxHeight: `${clampHeightPx}px`,
                ...(clamped
                  ? {
                      maskImage: `linear-gradient(to bottom, black ${fadeStartPx}px, transparent 100%)`,
                    }
                  : {}),
              }
            : undefined
        }
      >
        <div ref={contentRef} className="flow-root min-w-0">
          {props.children}
        </div>
      </div>
      {props.collapsible !== false && (clamped || props.expanded) && (
        <button
          type="button"
          data-scroll-anchor-ignore
          className={
            props.toggleClassName ??
            "mt-1 flex items-center gap-1 rounded-sm text-foreground/80 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 motion-reduce:transition-none pointer-coarse:min-h-10"
          }
          style={props.toggleStyle}
          aria-expanded={props.expanded}
          aria-controls={contentId}
          onClick={props.onToggle}
        >
          {props.expanded ? t("workspace:timeline_showLess") : t("workspace:timeline_showMore")}
          {!props.toggleClassName && (
            <DisclosureChevron open={props.expanded} className="text-current" />
          )}
        </button>
      )}
    </>
  );

  if (!props.bubble) return body;
  return (
    <div
      className={cn(
        props.bubble.className,
        multiLine || clamped || (props.collapsible !== false && props.expanded)
          ? USER_MESSAGE_BUBBLE_MULTILINE_RADIUS_CLASS_NAME
          : USER_MESSAGE_BUBBLE_RADIUS_CLASS_NAME,
      )}
      data-chat-find-document-id={props.bubble.findDocumentId}
      style={props.bubble.style}
    >
      {props.bubble.header}
      {body}
    </div>
  );
});
