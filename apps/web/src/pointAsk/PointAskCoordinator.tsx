// One local shortcut and one portal. Tucking the panel away keeps the same
// editor, screenshot, message subscription and draft alive.
import type { DesktopPointAskEvent, DesktopPointAskState, Mate } from "@synara/contracts";
import { useOpenMate } from "~/components/mates/matesNav";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { DISCLOSURE_POP_CLOSE_MS } from "~/lib/disclosureMotion";
import { POINT_ASK_HANDLE, pointAskFrameName } from "@synara/shared/pointAsk";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";

import { useAppSettings } from "~/appSettings";
import { t } from "~/i18n";
import { readExecutionContext } from "~/lib/hosts/executionContext";

import { PointAskPanel, type PointAskCaptureState } from "./PointAskPanel";
import { openDetachedWindow, type DetachedWindow } from "~/surfaces/detachedWindow";

/** The desktop's answer to the last enable or disable; null before the first. */
export const usePointAskStatus = create<{ readonly state: DesktopPointAskState | null }>(() => ({
  state: null,
}));

interface Ask {
  readonly requestId: string;
  readonly view: DetachedWindow;
  readonly capture: PointAskCaptureState;
}

export function PointAskCoordinator() {
  const bridge = window.desktopBridge?.pointAsk;
  if (!bridge || readExecutionContext()?.remote) return null;
  return <LocalPointAsk bridge={bridge} />;
}

type PointAskBridge = NonNullable<NonNullable<typeof window.desktopBridge>["pointAsk"]>;

function LocalPointAsk({ bridge }: { readonly bridge: PointAskBridge }) {
  const openMate = useOpenMate();
  const { settings } = useAppSettings();
  const enabled = settings.matesPointAndAsk;
  const [ask, setAsk] = useState<Ask | null>(null);
  // The ask owns its window: it closes when the ask ends or another replaces it, never with an
  // effect's cleanup (effects re-run; the window must not).
  const current = useRef<Ask | null>(null);
  const show = (next: Ask | null) => {
    if (current.current && current.current.view !== next?.view) current.current.view.close();
    current.current = next;
    setAsk(next);
  };

  useEffect(() => {
    let live = true;
    bridge
      .setEnabled(enabled, settings.pointAskShortcut)
      .then((state) => {
        if (live) usePointAskStatus.setState({ state });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [bridge, enabled, settings.pointAskShortcut]);

  const onEvent = useEffectEvent((event: DesktopPointAskEvent) => {
    if (event.type === "opened") {
      const view = openDetachedWindow({
        name: pointAskFrameName(event.requestId),
        title: t("mates:pointAsk_windowTitle"),
        transparent: true,
      });
      if (!view) void bridge.dismiss(event.requestId);
      show(view ? { requestId: event.requestId, view, capture: { status: "pending" } } : null);
      return;
    }
    const ask = current.current;
    if (!ask || ask.requestId !== event.requestId) return;
    show({
      ...ask,
      capture:
        event.type === "captured"
          ? { status: "ready", capture: event.capture }
          : { status: "failed", code: event.code },
    });
  });
  useEffect(() => bridge.onEvent((event) => onEvent(event)), [bridge]);
  // Leaving the app's tree (a reload) takes the panel with it.
  useEffect(() => () => current.current?.view.close(), []);

  if (!ask) return null;
  return (
    <AskWindow
      key={ask.requestId}
      ask={ask}
      bridge={bridge}
      onEnded={() => {
        if (current.current?.requestId === ask.requestId) show(null);
      }}
      edge={settings.pointAskEdge}
      onOpenSynara={(mate) => {
        openMate(mate);
        void bridge.openSynara();
      }}
    />
  );
}

function AskWindow({
  ask,
  bridge,
  onEnded,
  edge,
  onOpenSynara,
}: {
  readonly ask: Ask;
  readonly bridge: PointAskBridge;
  readonly onEnded: () => void;
  readonly edge: "left" | "right";
  readonly onOpenSynara: (mate: Mate) => void;
}) {
  const { requestId, view } = ask;
  const frame = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Hover only reveals the "Ask" label beside the face; a click opens the card.
  const [mode, setMode] = useState<"open" | "tucking" | "hidden" | "peek">("open");
  const hidden = mode === "hidden";
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const tuck = () => setMode(reduced ? "hidden" : "tucking");
  // Keep the full native surface until the card has folded into the handle.
  useEffect(() => {
    if (mode !== "tucking") return;
    const timer = view.window.setTimeout(() => setMode("hidden"), DISCLOSURE_POP_CLOSE_MS);
    return () => view.window.clearTimeout(timer);
  }, [mode, view]);
  const leaveTimer = useRef<number | null>(null);
  const cancelLeave = () => {
    if (leaveTimer.current !== null) view.window.clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  };
  const pinned = useRef(false);
  const selecting = useRef(false);
  const pin = () => {
    cancelLeave();
    pinned.current = true;
    setMode("open");
    view.window.requestAnimationFrame(() => {
      if (view.window.document.activeElement === view.window.document.body) input.current?.focus();
    });
  };
  const shown = useRef<{ height: number; mode: typeof mode; edge: typeof edge } | null>(null);

  // Size the window to the card after every change; the first report shows it.
  const present = useEffectEvent(() => {
    const element = frame.current;
    if (!element) return;
    const height = Math.ceil(element.getBoundingClientRect().height);
    const first = !shown.current;
    if (
      shown.current?.height === height &&
      shown.current.mode === mode &&
      shown.current.edge === edge
    )
      return;
    shown.current = { height, mode, edge };
    const folding = mode === "tucking";
    void bridge
      .present({ requestId, height, ...(hidden || folding ? { edge, folding } : {}) })
      .then(() => {
        if (first) input.current?.focus();
      });
  });
  useLayoutEffect(() => present());
  const ended = useEffectEvent(onEnded);
  const onBlur = useEffectEvent(() => {
    if (mode !== "open") return;
    if (pinned.current || selecting.current) return;
    if (input.current?.value.trim()) tuck();
    else void bridge.dismiss(requestId);
  });
  const onFocus = useEffectEvent(() => {
    if (mode === "open" && view.window.document.activeElement === view.window.document.body)
      input.current?.focus();
  });

  useEffect(() => {
    const child = view.window;
    const element = frame.current;
    // Late sizes (fonts, images, streamed words) come from the panel's own document.
    const panelWindow = element?.ownerDocument.defaultView;
    const observer = panelWindow ? new panelWindow.ResizeObserver(() => present()) : null;
    if (element) observer?.observe(element);
    const close = () => void bridge.dismiss(requestId);
    const onKeyDown = (event: KeyboardEvent) => {
      // Escape first ends an input method's composition, not the ask.
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault();
        close();
      }
    };
    // The desktop closed the window (Escape, a new ask, the shortcut turned off).
    const onGone = () => ended();
    child.addEventListener("keydown", onKeyDown);
    child.addEventListener("focus", onFocus);
    child.addEventListener("blur", onBlur);
    child.addEventListener("pagehide", onGone);
    return () => {
      observer?.disconnect();
      if (leaveTimer.current !== null) child.clearTimeout(leaveTimer.current);
      child.removeEventListener("keydown", onKeyDown);
      child.removeEventListener("focus", onFocus);
      child.removeEventListener("blur", onBlur);
      child.removeEventListener("pagehide", onGone);
    };
  }, [bridge, requestId, view]);

  return createPortal(
    <div
      ref={frame}
      className="hb point-ask"
      data-mode={mode}
      data-edge={edge}
      style={
        {
          "--handle-width": POINT_ASK_HANDLE.width + "px",
          "--handle-height": POINT_ASK_HANDLE.height + "px",
          "--fold-in": DISCLOSURE_POP_CLOSE_MS + "ms",
        } as React.CSSProperties
      }
      onMouseEnter={cancelLeave}
      onMouseLeave={() => {
        if (mode !== "peek") return;
        cancelLeave();
        leaveTimer.current = view.window.setTimeout(
          () => setMode((current) => (current === "peek" ? "hidden" : current)),
          DISCLOSURE_POP_CLOSE_MS,
        );
      }}
      onPointerDownCapture={() => {
        if (mode === "peek") pin();
      }}
      onKeyDownCapture={() => {
        if (mode === "peek") pin();
      }}
    >
      <PointAskPanel
        mode={mode}
        onHide={() => {
          input.current?.blur();
          tuck();
        }}
        onPeek={() => setMode("peek")}
        onShow={pin}
        capture={ask.capture}
        onSelectImage={async () => {
          selecting.current = true;
          try {
            return await bridge.select(requestId);
          } finally {
            selecting.current = false;
            input.current?.focus();
          }
        }}
        inputRef={input}
        onOpenSynara={onOpenSynara}
        onClose={() => void bridge.dismiss(requestId)}
        onAsked={() => {
          pinned.current = true;
        }}
      />
    </div>,
    view.root,
  );
}
