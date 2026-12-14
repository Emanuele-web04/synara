// FILE: PointAskCoordinator.tsx
// Purpose: Point and ask SynMate in the main window's renderer (desktop, macOS, Mates on): turns
//          the desktop shortcut on while the setting is, and for each ask opens the panel's
//          window, portals PointAskPanel into it, reports its height (the desktop app places it
//          by the pointer), and closes it on Escape, on a click away before anything was asked,
//          or from its own buttons. The desktop status (shortcut taken or not) feeds Settings.
// Layer: Root coordinator (mounted once)
// Exports: PointAskCoordinator, usePointAskStatus

import type { DesktopPointAskEvent, DesktopPointAskState } from "@synara/contracts";
import { pointAskFrameName } from "@synara/shared/pointAsk";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";

import { useAppSettings } from "~/appSettings";
import { t } from "~/i18n";
import { readExecutionContext } from "~/lib/hosts/executionContext";

import { PointAskPanel, type PointAskCaptureState } from "./PointAskPanel";
import { openPointAskWindow, type PointAskWindow } from "./pointAskWindow";

/** The desktop's answer to the last enable or disable; null before the first. */
export const usePointAskStatus = create<{ readonly state: DesktopPointAskState | null }>(() => ({
  state: null,
}));

interface Ask {
  readonly requestId: string;
  readonly view: PointAskWindow;
  readonly capture: PointAskCaptureState;
}

export function PointAskCoordinator() {
  const bridge = window.desktopBridge?.pointAsk;
  if (!bridge || readExecutionContext()?.remote) return null;
  return <LocalPointAsk bridge={bridge} />;
}

type PointAskBridge = NonNullable<NonNullable<typeof window.desktopBridge>["pointAsk"]>;

function LocalPointAsk({ bridge }: { readonly bridge: PointAskBridge }) {
  const navigate = useNavigate();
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
      .setEnabled(enabled)
      .then((state) => {
        if (live) usePointAskStatus.setState({ state });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [bridge, enabled]);

  const onEvent = useEffectEvent((event: DesktopPointAskEvent) => {
    if (event.type === "opened") {
      const view = openPointAskWindow(
        pointAskFrameName(event.requestId),
        t("mates:pointAsk_windowTitle"),
      );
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
      onOpenSynara={() => {
        void navigate({ to: "/mates", search: {} });
        void bridge.openSynara();
      }}
    />
  );
}

function AskWindow({
  ask,
  bridge,
  onEnded,
  onOpenSynara,
}: {
  readonly ask: Ask;
  readonly bridge: PointAskBridge;
  readonly onEnded: () => void;
  readonly onOpenSynara: () => void;
}) {
  const { requestId, view } = ask;
  const frame = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const asked = useRef(false);
  const shownHeight = useRef(0);

  // Size the window to the card after every change; the first report shows it.
  const present = useEffectEvent(() => {
    const element = frame.current;
    if (!element) return;
    const height = Math.ceil(element.getBoundingClientRect().height);
    if (height === shownHeight.current) return;
    const first = shownHeight.current === 0;
    shownHeight.current = height;
    void bridge.present({ requestId, height }).then(() => {
      if (first) input.current?.focus();
    });
  });
  useLayoutEffect(() => present());
  const ended = useEffectEvent(onEnded);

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
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        close();
      }
    };
    const onFocus = () => {
      if (child.document.activeElement === child.document.body) input.current?.focus();
    };
    // A click away before anything was asked lets the pointing go, as Spotlight does.
    const onBlur = () => {
      if (!asked.current) close();
    };
    // The desktop closed the window (Escape, a new ask, the shortcut turned off).
    const onGone = () => ended();
    child.addEventListener("keydown", onKeyDown);
    child.addEventListener("focus", onFocus);
    child.addEventListener("blur", onBlur);
    child.addEventListener("pagehide", onGone);
    return () => {
      observer?.disconnect();
      child.removeEventListener("keydown", onKeyDown);
      child.removeEventListener("focus", onFocus);
      child.removeEventListener("blur", onBlur);
      child.removeEventListener("pagehide", onGone);
    };
  }, [bridge, requestId, view]);

  return createPortal(
    <div ref={frame} className="hb point-ask">
      <div className="point-ask__card">
        <PointAskPanel
          capture={ask.capture}
          inputRef={input}
          onOpenSynara={onOpenSynara}
          onClose={() => void bridge.dismiss(requestId)}
          onAsked={() => {
            asked.current = true;
          }}
        />
      </div>
    </div>,
    view.root,
  );
}
