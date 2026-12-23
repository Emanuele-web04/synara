import { useSyncExternalStore } from "react";

export type ResolvedMode = "light" | "dark";

const media =
  typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

export function applySystemTheme(): void {
  document.documentElement.dataset.theme = media?.matches ? "dark" : "light";
  if (!watching && media) {
    watching = true;
    media.addEventListener("change", () => {
      document.documentElement.dataset.theme = media.matches ? "dark" : "light";
      for (const fn of listeners) fn();
    });
  }
}

export function getMode(): ResolvedMode {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

const listeners = new Set<() => void>();
let watching = false;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useResolvedMode(): ResolvedMode {
  return useSyncExternalStore(subscribe, getMode);
}
