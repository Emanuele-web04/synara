import type { InlineVisualActivityPayload, ThreadId } from "@synara/contracts";
import {
  buildInlineVisualDocument,
  clampInlineVisualHeight,
  inlineVisualThemeMessage,
  readInlineVisualFrameMessage,
  type InlineVisualTheme,
} from "@synara/shared/inlineVisual";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { useInlineVisualTheme } from "~/hooks/useInlineVisualTheme";
import { DISCLOSURE_FADE_MOTION_CLASS } from "~/lib/disclosureMotion";
import { RotateCcwIcon } from "~/lib/icons";
import { inlineVisualQueryOptions } from "~/lib/providerReactQuery";
import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { CopyTextButton } from "../ui/copyTextButton";
import { IconButton } from "../ui/icon-button";
import { useTranslation } from "~/i18n";

export function InlineVisualFrame(props: {
  readonly threadId: ThreadId;
  readonly visual: InlineVisualActivityPayload;
  readonly onScrollIntent?: ((upward: boolean) => void) | undefined;
}) {
  const { t } = useTranslation();

  // A document navigating its own iframe cannot be intercepted before the network request in browsers; desktop frames share the native guard.
  return isDesktopPresentation ? (
    <DesktopInlineVisualFrame {...props} />
  ) : (
    <InlineVisualNotice title={props.visual.title} message={t("chat:htmlDesktopOnly")} />
  );
}

function DesktopInlineVisualFrame({
  threadId,
  visual,
  onScrollIntent,
}: {
  readonly threadId: ThreadId;
  readonly visual: InlineVisualActivityPayload;
  readonly onScrollIntent?: ((upward: boolean) => void) | undefined;
}) {
  const { t } = useTranslation();

  const theme = useInlineVisualTheme();
  const visualDocument = useQuery(
    inlineVisualQueryOptions({ threadId, visualId: visual.visualId }),
  );
  const [generation, setGeneration] = useState(0);
  const [stopped, setStopped] = useState(false);
  const reload = () => {
    setStopped(false);
    setGeneration((value) => value + 1);
  };
  const html = visualDocument.data;

  return (
    <figure className="group/inline-visual relative m-0 min-w-0" aria-label={visual.title}>
      {html !== undefined && !stopped ? (
        <>
          <InlineVisualDocument
            key={`${visual.visualId}:${generation}`}
            html={html}
            title={visual.title}
            reservedHeight={visual.height}
            theme={theme}
            onStopped={() => setStopped(true)}
            onScrollIntent={onScrollIntent}
          />
          <div
            className={cn(
              DISCLOSURE_FADE_MOTION_CLASS,
              "absolute end-1 top-1 flex items-center gap-0.5 rounded-md border border-border bg-popover/90 p-0.5 opacity-0 shadow-xs backdrop-blur-sm focus-within:opacity-100 group-hover/inline-visual:opacity-100 pointer-coarse:opacity-100",
            )}
          >
            <CopyTextButton text={html} label={t("chat:source")} className="text-ui-xs" />
            <IconButton
              label={t("chat:reloadVisual")}
              tooltip={t("computer:panel_reload")}
              onClick={reload}
            >
              <RotateCcwIcon className="size-3.5" />
            </IconButton>
          </div>
        </>
      ) : stopped ? (
        <InlineVisualNotice
          title={visual.title}
          message={t("chat:thisVisualStoppedBecauseItCouldNotStayIsolated")}
          action="Reload"
          onAction={reload}
        />
      ) : visualDocument.isError ? (
        <InlineVisualNotice
          title={visual.title}
          message={t("chat:visualUnavailable")}
          {...(isRetryable(visualDocument.error)
            ? { action: "Retry", onAction: () => void visualDocument.refetch() }
            : {})}
        />
      ) : (
        <div
          className="flex items-center justify-center rounded-lg bg-muted/40 text-muted-foreground text-ui-xs"
          style={{ height: clampInlineVisualHeight(visual.height) }}
          role="status"
        >
          {t("chat:loadingVisual")}
        </div>
      )}
    </figure>
  );
}

function isRetryable(error: unknown): boolean {
  return (error as { retryable?: unknown } | null)?.retryable !== false;
}

function InlineVisualNotice(props: {
  readonly title: string;
  readonly message: string;
  readonly action?: string;
  readonly onAction?: () => void;
}) {
  return (
    <div
      className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-muted-foreground text-ui-sm"
      role="status"
    >
      <span className="max-w-[40%] truncate text-foreground">{props.title}</span>
      <span className="min-w-0 flex-1">{props.message}</span>
      {props.action && props.onAction ? (
        <Button size="xs" variant="outline" onClick={props.onAction}>
          {props.action}
        </Button>
      ) : null}
    </div>
  );
}

function InlineVisualDocument({
  html,
  title,
  reservedHeight,
  theme,
  onStopped,
  onScrollIntent,
}: {
  readonly html: string;
  readonly title: string;
  readonly reservedHeight: number;
  readonly theme: InlineVisualTheme;
  readonly onStopped: () => void;
  readonly onScrollIntent?: ((upward: boolean) => void) | undefined;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Built once per mount with that moment's theme; later changes arrive as messages, since a new srcdoc would reload the page and lose state.
  const [srcDoc] = useState(() => buildInlineVisualDocument(html, theme));
  const callbacks = useRef({ onStopped, onScrollIntent });
  const loads = useRef(0);
  const loadedWindow = useRef<Window | null>(null);
  useLayoutEffect(() => {
    callbacks.current = { onStopped, onScrollIntent };
  });

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage(inlineVisualThemeMessage(theme), "*");
  }, [theme]);

  // Registered in the commit that inserts the frame: a fast page can post its
  // first size before a passive effect would run.
  useLayoutEffect(() => {
    let heightTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingHeight: number | undefined;
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      // Only the frame's own window: the page origin is opaque, so this is the only way to tell its messages from anyone else's.
      if (frame === null || event.source === null || event.source !== frame.contentWindow) {
        return;
      }
      const message = readInlineVisualFrameMessage(event.data);
      if (message === undefined) return;
      if (message.type === "size") {
        pendingHeight = clampInlineVisualHeight(message.height);
        if (heightTimer === undefined) {
          heightTimer = setTimeout(() => {
            heightTimer = undefined;
            setContentHeight(pendingHeight ?? null);
          }, 100);
        }
      } else if (message.type === "stopped") {
        callbacks.current.onStopped();
      } else if (message.type === "scroll-intent") {
        callbacks.current.onScrollIntent?.(message.upward);
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      if (heightTimer !== undefined) clearTimeout(heightTimer);
    };
  }, []);

  const onLoad = () => {
    // srcdoc loads once per browsing context; a second load there means the page navigated its own frame (desktop blocks it), so stop showing it.
    const frameWindow = frameRef.current?.contentWindow ?? null;
    if (frameWindow !== loadedWindow.current) {
      loadedWindow.current = frameWindow;
      loads.current = 0;
    }
    loads.current += 1;
    if (loads.current > 1) {
      callbacks.current.onStopped();
      return;
    }
    setLoaded(true);
    frameRef.current?.contentWindow?.postMessage(inlineVisualThemeMessage(theme), "*");
  };
  const height = contentHeight ?? clampInlineVisualHeight(reservedHeight);
  const colorScheme = loaded ? theme.appearance : "light";
  return (
    <iframe
      ref={frameRef}
      srcDoc={srcDoc}
      title={title}
      // Never allow-same-origin: the opaque origin keeps the page from app storage, cookies and DOM; forms only so submits run (CSP blocks them).
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      onLoad={onLoad}
      className="block w-full border-0 bg-transparent"
      // A frame whose color scheme differs from its document's paints an opaque canvas, so the blank document would flash until the page is in.
      style={{ height, colorScheme }}
      data-inline-visual-frame=""
    />
  );
}
