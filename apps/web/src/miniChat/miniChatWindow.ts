// FILE: miniChatWindow.ts
// Purpose: Open the mini chat window and keep it looking like the app:
//          a blank see-through native window without a frame, whose
//          document mirrors the app's stylesheets, theme and font settings.
// Layer: Web runtime helper (DOM)
// Exports: acquireMiniChatWindow, mirrorDocumentAppearance, isMiniChatAvailable

import { DESKTOP_MINI_CHAT_WINDOW_NAME } from "@synara/contracts";
import { NOTCH_ISLAND_BETA_FEATURE } from "@synara/shared/betaFeatures";

import { isBetaFeatureOn, QUICK_CHAT_ON } from "../betaFeatures";
import { isMacNavigatorPlatform } from "../lib/utils";

/**
 * Whether this host may draw the mini chat: wherever the quick chat or the notch island
 * is. It needs no plan. Desktop main re-checks before it lets the window open.
 */
export function isMiniChatAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    isMacNavigatorPlatform() &&
    window.desktopBridge?.miniChat !== undefined &&
    (QUICK_CHAT_ON || isBetaFeatureOn(NOTCH_ISLAND_BETA_FEATURE))
  );
}

/** Root attributes that describe the main window itself, not the app's look. */
const UNMIRRORED_ROOT_ATTRIBUTES = new Set(["data-window-transparent", "data-workspace-frame"]);
const MIRRORED_MARK = "data-mini-chat-mirrored";

export interface MiniChatWindowHost {
  readonly window: Window;
  /** Where the chat is rendered. */
  readonly root: HTMLElement;
  /** Where its menus, popovers and tooltips open. */
  readonly body: HTMLElement;
}

interface SharedWindow {
  readonly host: MiniChatWindowHost;
  readonly stopMirroring: () => void;
  pendingClose: ReturnType<typeof setTimeout> | null;
}

const sharedWindows = new Map<string, SharedWindow>();

/**
 * Copies the app's look into `target` and keeps it current: the stylesheets (which the
 * dev server swaps live), and the root element's theme classes and typography variables.
 */
export function mirrorDocumentAppearance(source: Document, target: Document): () => void {
  const base = target.createElement("base");
  base.href = source.baseURI;
  target.head.append(base);
  // The app paints its own background; these windows are see-through around what they show,
  // and a glass menu has nothing to blur where it hangs over the desktop.
  const clear = target.createElement("style");
  clear.textContent =
    "html,body{background:transparent!important;overflow:hidden}" +
    ":root{--app-overlay-backing:var(--popover)!important;--app-composer-picker-surface:var(--popover)!important}";
  target.head.append(clear);

  const syncRoot = () => {
    const from = source.documentElement;
    const to = target.documentElement;
    for (const name of to.getAttributeNames()) {
      if (!from.hasAttribute(name)) to.removeAttribute(name);
    }
    for (const name of from.getAttributeNames()) {
      if (UNMIRRORED_ROOT_ATTRIBUTES.has(name)) continue;
      const value = from.getAttribute(name) ?? "";
      if (to.getAttribute(name) !== value) to.setAttribute(name, value);
    }
    if (target.body.className !== source.body.className) {
      target.body.className = source.body.className;
    }
  };
  const syncStyles = () => {
    for (const stale of target.head.querySelectorAll(`[${MIRRORED_MARK}]`)) stale.remove();
    for (const node of source.head.querySelectorAll('style, link[rel="stylesheet"]')) {
      const copy = target.importNode(node, true) as HTMLElement;
      copy.setAttribute(MIRRORED_MARK, "");
      target.head.append(copy);
    }
  };
  syncRoot();
  syncStyles();

  let stylesQueued = false;
  const styleObserver = new MutationObserver(() => {
    if (stylesQueued) return;
    stylesQueued = true;
    queueMicrotask(() => {
      stylesQueued = false;
      syncStyles();
    });
  });
  styleObserver.observe(source.head, { childList: true, subtree: true, characterData: true });
  const rootObserver = new MutationObserver(syncRoot);
  rootObserver.observe(source.documentElement, { attributes: true });
  rootObserver.observe(source.body, { attributes: true, attributeFilter: ["class"] });

  return () => {
    styleObserver.disconnect();
    rootObserver.disconnect();
  };
}

/**
 * The mini chat window, opened on first use. Returns null where the host does not allow
 * it (a plain browser, or a desktop build without the notch island). Call `release` when
 * done: the window closes unless it is acquired again right away, as a remount does.
 */
export function acquireMiniChatWindow(
  title: string,
  name: string = DESKTOP_MINI_CHAT_WINDOW_NAME,
): { host: MiniChatWindowHost; release: () => void } | null {
  let shared = sharedWindows.get(name);
  if (shared?.pendingClose) {
    clearTimeout(shared.pendingClose);
    shared.pendingClose = null;
  }
  if (shared?.host.window.closed) {
    shared.stopMirroring();
    sharedWindows.delete(name);
    shared = undefined;
  }
  if (!shared) {
    const child = window.open("about:blank", name, "popup");
    if (!child) return null;
    const target = child.document;
    target.title = title;
    const stopMirroring = mirrorDocumentAppearance(document, target);
    const root = target.createElement("div");
    target.body.append(root);
    shared = {
      host: { window: child, root, body: target.body },
      stopMirroring,
      pendingClose: null,
    };
    sharedWindows.set(name, shared);
  }
  const current = shared;
  return {
    host: current.host,
    release: () => {
      current.pendingClose = setTimeout(() => {
        current.pendingClose = null;
        if (sharedWindows.get(name) !== current) return;
        sharedWindows.delete(name);
        current.stopMirroring();
        if (!current.host.window.closed) current.host.window.close();
      }, 0);
    },
  };
}
