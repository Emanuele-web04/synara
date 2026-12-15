// FILE: globalDictation.ts
// Purpose: Bind a Mac shortcut to one renderer-owned recording and its original text field.
// Layer: Desktop main process

import { randomUUID } from "node:crypto";

import type { DesktopGlobalDictationCommand, KeybindingShortcut } from "@synara/contracts";
import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  powerMonitor,
  systemPreferences,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron";
import { DESKTOP_IPC_CHANNELS } from "./ipcChannels";
import { createVoiceOverlay } from "./voiceOverlay";
import type { WindowMaterialAddon } from "./windowMaterial";

const IPC = DESKTOP_IPC_CHANNELS.globalDictation;
function accelerator(raw: unknown): string | null {
  if (raw === undefined) return "Control+Option+D";
  if (!raw || typeof raw !== "object") return null;
  const { key, ctrlKey, altKey, shiftKey, modKey, metaKey } = raw as Partial<KeybindingShortcut>;
  if (typeof key !== "string" || !/^[a-z0-9]$/u.test(key)) return null;
  const command = modKey === true || metaKey === true;
  if (ctrlKey !== true && !command) return null;
  const modifiers = [
    ctrlKey === true && "Control",
    altKey === true && "Option",
    shiftKey === true && "Shift",
    command && "Command",
  ].filter(Boolean);
  return modifiers.length >= 2 ? [...modifiers, key.toUpperCase()].join("+") : null;
}

function reserve(key: string, callback: () => void): boolean {
  try {
    return !globalShortcut.isRegistered(key) && globalShortcut.register(key, callback);
  } catch {
    return false;
  }
}

function hasPermissions(): boolean {
  return (
    systemPreferences.getMediaAccessStatus("microphone") === "granted" &&
    systemPreferences.isTrustedAccessibilityClient(false)
  );
}

/** The trusted renderer owns capture. Only the registered shortcut starts a session. */
export function registerGlobalDictation(options: {
  loadAddon: () => WindowMaterialAddon | null;
  isTrusted: (event: IpcMainInvokeEvent) => boolean;
}): () => void {
  const overlay = createVoiceOverlay(cancel, () => {
    // Never open the mic without a visible indicator.
    if (session?.phase === "starting") send("start");
  });
  let registeredKey: string | null = null;
  let owner: WebContents | null = null;
  let session: {
    id: string;
    phase: "starting" | "recording" | "stopping";
    returnedToApp: boolean;
  } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function send(action: DesktopGlobalDictationCommand["action"]) {
    if (session && owner && !owner.isDestroyed() && !owner.isCrashed()) {
      owner.send(IPC.command, { id: session.id, action } satisfies DesktopGlobalDictationCommand);
    }
  }

  function finish(outcome: "cancel" | "error" | "done", text?: string): boolean {
    if (!session) return false;
    if (outcome !== "done") send("cancel");
    session = null;
    clearTimeout(timer);
    globalShortcut.unregister("Escape");
    let wrote = false;
    try {
      wrote = options.loadAddon()?.endDictation?.(text) ?? false;
    } catch {
      // Preserve the copy fallback even if the accessibility bridge fails.
    }
    const inserted = Boolean(text) && wrote;
    if (inserted || outcome === "cancel" || BrowserWindow.getFocusedWindow()) overlay.hide();
    else overlay.show("error");
    return inserted;
  }

  function cancel() {
    finish("cancel");
  }

  function timeout() {
    finish("error");
  }

  function toggle() {
    if (session) {
      if (session.phase === "starting") return cancel();
      if (session.phase === "stopping") return;
      session.phase = "stopping";
      clearTimeout(timer);
      timer = setTimeout(timeout, 120_000);
      overlay.show("processing");
      send("stop");
      return;
    }
    if (!owner || owner.isDestroyed() || owner.isCrashed() || owner.isLoadingMainFrame()) return;
    const focused = BrowserWindow.getFocusedWindow();
    if (focused) {
      if (focused.webContents === owner)
        owner.send(IPC.command, {
          id: randomUUID(),
          action: "composer",
        } satisfies DesktopGlobalDictationCommand);
      return;
    }
    const addon = options.loadAddon();
    if (
      !hasPermissions() ||
      addon?.readScreenLocked?.() !== false ||
      !addon.beginDictation ||
      !addon.endDictation ||
      !reserve("Escape", cancel)
    ) {
      overlay.show("error");
      return;
    }
    clearTimeout(timer);
    session = { id: randomUUID(), phase: "starting", returnedToApp: false };
    try {
      if (!addon.beginDictation()) return void finish("error");
    } catch {
      finish("error");
      return;
    }
    overlay.hide();
    timer = setTimeout(timeout, 15_000);
    overlay.show("starting");
  }

  function navigate({
    isMainFrame,
    isSameDocument,
  }: {
    isMainFrame: boolean;
    isSameDocument: boolean;
  }) {
    if (isMainFrame && !isSameDocument) disable();
  }

  function disable() {
    cancel();
    clearTimeout(timer);
    overlay.hide();
    if (!owner) return;
    owner.off("did-start-navigation", navigate);
    owner.off("render-process-gone", disable);
    owner.off("destroyed", disable);
    owner = null;
    if (registeredKey) globalShortcut.unregister(registeredKey);
    registeredKey = null;
  }

  ipcMain.handle(IPC.setEnabled, (event, enabled: unknown, shortcut: unknown) => {
    if (!options.isTrusted(event) || typeof enabled !== "boolean") return false;
    if (!enabled) {
      disable();
      return true;
    }
    const addon = options.loadAddon();
    if (
      !hasPermissions() ||
      !addon?.beginDictation ||
      !addon.endDictation ||
      !addon.readScreenLocked
    ) {
      disable();
      return false;
    }
    const key = accelerator(shortcut);
    if (!key) return false;
    if (owner === event.sender && registeredKey === key) return true;
    disable();
    if (!reserve(key, toggle)) return false;
    registeredKey = key;
    owner = event.sender;
    owner.on("did-start-navigation", navigate);
    owner.once("render-process-gone", disable);
    owner.once("destroyed", disable);
    return true;
  });

  ipcMain.handle(IPC.report, (event, raw: unknown) => {
    if (
      !options.isTrusted(event) ||
      event.sender !== owner ||
      !session ||
      !raw ||
      typeof raw !== "object"
    )
      return false;
    const { id, phase, text, level, preview, theme } = raw as Record<string, unknown>;
    if (id !== session.id) return false;
    if (phase === "error") {
      finish("error");
      return true;
    }
    if (phase === "recording" && session.phase !== "stopping") {
      if (level !== undefined && (typeof level !== "number" || !Number.isFinite(level)))
        return false;
      if (preview !== undefined && (typeof preview !== "string" || preview.length > 512))
        return false;
      if (session.phase === "starting") {
        session.phase = "recording";
        clearTimeout(timer);
        // Stop at the clip limit even when the hidden renderer throttles timers.
        timer = setTimeout(toggle, 120_000);
      }
      overlay.show(
        "recording",
        level === undefined ? 0 : Math.max(0, Math.min(level, 1)),
        preview,
        theme,
      );
      return session?.id === id;
    }
    if (session.phase !== "stopping") return false;
    if (phase === "processing") return true;
    if (phase !== "done" || typeof text !== "string") return false;
    const canInsert =
      !session.returnedToApp &&
      !BrowserWindow.getFocusedWindow() &&
      text.trim() &&
      hasPermissions() &&
      options.loadAddon()?.readScreenLocked?.() === false;
    return finish("done", canInsert ? text : undefined);
  });

  function returnedToSynara() {
    // No invisible recording. Preserve captured speech for the copy fallback
    // when the original field loses focus instead of inserting into Synara.
    // Keep the copy fallback even if focus leaves Synara again while the
    // final decode is still running.
    if (session) session.returnedToApp = true;
    if (session?.phase === "starting") cancel();
    if (session?.phase === "recording") toggle();
    overlay.hide();
  }

  app.on("browser-window-focus", returnedToSynara);
  powerMonitor.on("lock-screen", cancel);
  powerMonitor.on("suspend", cancel);
  powerMonitor.on("user-did-resign-active", cancel);
  return () => {
    disable();
    overlay.dispose();
    app.off("browser-window-focus", returnedToSynara);
    powerMonitor.off("lock-screen", cancel);
    powerMonitor.off("suspend", cancel);
    powerMonitor.off("user-did-resign-active", cancel);
    ipcMain.removeHandler(IPC.setEnabled);
    ipcMain.removeHandler(IPC.report);
  };
}
