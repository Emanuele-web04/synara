// FILE: quickChatWindow.ts
// Purpose: The quick chat window's global shortcut and its show/hide lifecycle: a floating
//          prompt the user calls up from any app, even with Synara in the background.
// Layer: Desktop main-process feature
// Exports: QuickChatController, quickChatWindowBounds, QUICK_CHAT_WINDOW_SIZE

import {
  DesktopQuickChatShortcuts,
  type DesktopQuickChatShortcutStatus,
  type DesktopQuickChatState,
} from "@synara/contracts";
import { quickChatShortcutConflict } from "@synara/shared/quickChat";
import { Schema } from "effect";
import type { GlobalShortcut, Rectangle } from "electron";

import { keybindingShortcutToAccelerator } from "./menuShortcuts";

type ShortcutRegistry = Pick<GlobalShortcut, "register" | "unregister">;

/**
 * The window is taller than the composer so the model picker and other composer menus
 * can open below it without being clipped; the page keeps that extra room transparent.
 */
export const QUICK_CHAT_WINDOW_SIZE = { width: 720, height: 460 } as const;

/** Centered on the display, a little under a fifth of the way down, like Spotlight. */
export function quickChatWindowBounds(
  workArea: Rectangle,
  size: { readonly width: number; readonly height: number } = QUICK_CHAT_WINDOW_SIZE,
): Rectangle {
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  const preferredY = workArea.y + Math.round(workArea.height * 0.18);
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: Math.min(preferredY, workArea.y + workArea.height - height),
    width,
    height,
  };
}

/** The part of a BrowserWindow the controller drives. */
export interface QuickChatWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isFocused(): boolean;
  setBounds(bounds: Rectangle): void;
  show(): void;
  focus(): void;
  hide(): void;
  destroy(): void;
  readonly webContents: { send(channel: string): void };
}

export interface QuickChatControllerOptions {
  /** False off macOS and on Stable: nothing is registered and no window is created. */
  readonly available: boolean;
  readonly platform: NodeJS.Platform;
  readonly shortcutRegistry: ShortcutRegistry;
  readonly createWindow: () => QuickChatWindow;
  /** Work area of the display the pointer is on, where the window opens. */
  readonly displayWorkArea: () => Rectangle;
  /** Channel told each time the window is shown, so the page can focus its prompt. */
  readonly shownChannel: string;
  readonly onError?: (message: string) => void;
}

const isQuickChatShortcuts = Schema.is(DesktopQuickChatShortcuts);

export class QuickChatController {
  readonly #options: QuickChatControllerOptions;
  #window: QuickChatWindow | null = null;
  #registeredAccelerators: string[] = [];
  #reportedKey: string | null = null;
  #state: DesktopQuickChatState;
  #disposed = false;

  constructor(options: QuickChatControllerOptions) {
    this.#options = options;
    this.#state = { available: options.available, shortcuts: [] };
  }

  get state(): DesktopQuickChatState {
    return this.#state;
  }

  /** Whether `window` is the quick chat window. */
  owns(window: unknown): boolean {
    return window !== null && window === this.#window;
  }

  /**
   * Registers the user's `quickChat.toggle` shortcuts system-wide, replacing the previous
   * ones. A chord another app holds is reported as taken; one that would break typing or
   * a universal action in other apps is refused and never registered. An invalid payload
   * leaves the current registration alone.
   */
  setShortcuts(payload: unknown): DesktopQuickChatState {
    if (!this.#options.available || this.#disposed || !isQuickChatShortcuts(payload)) {
      return this.#state;
    }
    const reportedKey = JSON.stringify(payload);
    if (reportedKey === this.#reportedKey) return this.#state;
    this.#reportedKey = reportedKey;
    this.#releaseShortcuts();

    const shortcuts: DesktopQuickChatShortcutStatus[] = [];
    for (const shortcut of payload) {
      const accelerator = keybindingShortcutToAccelerator(shortcut, this.#options.platform);
      const conflict = accelerator
        ? quickChatShortcutConflict(shortcut)
        : "This key cannot be a shortcut in every app.";
      if (!accelerator || conflict) {
        shortcuts.push({ shortcut, status: "refused", ...(conflict ? { reason: conflict } : {}) });
        continue;
      }
      if (this.#registeredAccelerators.includes(accelerator)) continue;
      const registered = this.#register(accelerator);
      if (registered) this.#registeredAccelerators.push(accelerator);
      shortcuts.push({ shortcut, status: registered ? "registered" : "taken" });
    }
    this.#state = { available: true, shortcuts };
    return this.#state;
  }

  /** The shortcut's action: hides a focused window, shows it otherwise. */
  toggle(): void {
    const window = this.#liveWindow();
    if (window?.isVisible() && window.isFocused()) {
      this.hide();
      return;
    }
    this.show();
  }

  show(): void {
    if (!this.#options.available || this.#disposed) return;
    let window = this.#liveWindow();
    if (!window) {
      try {
        window = this.#options.createWindow();
      } catch (error) {
        this.#options.onError?.(`could not create the window: ${String(error)}`);
        return;
      }
      this.#window = window;
    }
    // Reposition on every show: the pointer may be on another display by now.
    window.setBounds(quickChatWindowBounds(this.#options.displayWorkArea()));
    window.show();
    window.focus();
    window.webContents.send(this.#options.shownChannel);
  }

  hide(): void {
    const window = this.#liveWindow();
    if (window?.isVisible()) window.hide();
  }

  /** Releases the shortcuts and closes the window; used when the app quits. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#releaseShortcuts();
    const window = this.#liveWindow();
    this.#window = null;
    window?.destroy();
  }

  #liveWindow(): QuickChatWindow | null {
    const window = this.#window;
    if (window && !window.isDestroyed()) return window;
    this.#window = null;
    return null;
  }

  #register(accelerator: string): boolean {
    try {
      return this.#options.shortcutRegistry.register(accelerator, () => this.toggle());
    } catch (error) {
      this.#options.onError?.(`could not register ${accelerator}: ${String(error)}`);
      return false;
    }
  }

  #releaseShortcuts(): void {
    const accelerators = this.#registeredAccelerators;
    this.#registeredAccelerators = [];
    for (const accelerator of accelerators) {
      try {
        this.#options.shortcutRegistry.unregister(accelerator);
      } catch {
        // Electron may already have cleared global shortcuts during app shutdown.
      }
    }
  }
}
