// FILE: quickChatShortcut.ts
// Purpose: The quick chat's global shortcut: a chord the user presses in any app, even
//          with Synara in the background, to start a new chat in the mini chat window.
// Layer: Desktop main-process feature
// Exports: QuickChatController, quickChatWindowBounds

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

/** Centered on the display, a little under a fifth of the way down, like Spotlight. */
export function quickChatWindowBounds(
  workArea: Rectangle,
  size: { readonly width: number; readonly height: number },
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

export interface QuickChatControllerOptions {
  /** False off macOS: nothing is registered. */
  readonly available: boolean;
  readonly platform: NodeJS.Platform;
  readonly shortcutRegistry: ShortcutRegistry;
  /** The shortcut's action: open a new chat, or put away the one it just opened. */
  readonly onToggle: () => void;
  readonly onError?: (message: string) => void;
}

const isQuickChatShortcuts = Schema.is(DesktopQuickChatShortcuts);

export class QuickChatController {
  readonly #options: QuickChatControllerOptions;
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

  /** Releases the shortcuts; used when the app quits. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#releaseShortcuts();
  }

  #register(accelerator: string): boolean {
    try {
      return this.#options.shortcutRegistry.register(accelerator, () => {
        if (!this.#disposed) this.#options.onToggle();
      });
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
