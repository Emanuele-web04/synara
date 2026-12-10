// FILE: matesRouteMemory.ts
// Purpose: Remembers that the window was on the Mates page (and which mate) so a relaunch, which
//          lands on the app's index, returns there instead of Home (SynMate, Beta). Any other page
//          forgets it; the index itself leaves it alone, since a launch passes through it.
// Layer: Browser storage helper (per execution host, like the sidebar's last thread route)
// Exports: MatesPageMemory, rememberMatesRoute, readMatesPageMemory

import { executionStorage } from "../lib/hosts/executionStorage";

const STORAGE_KEY = "synara:mates-page:v1";

/** The Mates page's search to reopen (`{}` is SynMate's chat). */
export interface MatesPageMemory {
  readonly mate?: string;
}

/** Records where the window is: the Mates page with its `?mate`, or another page (null). */
export function rememberMatesRoute(pathname: string, mate: string | undefined): void {
  if (pathname === "/") return;
  try {
    if (pathname === "/mates") {
      executionStorage.setItem(STORAGE_KEY, JSON.stringify(mate ? { mate } : {}));
    } else {
      executionStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Storage blocked: a relaunch lands on Home as it always did.
  }
}

/** The Mates page the window was on when it closed, or null. */
export function readMatesPageMemory(): MatesPageMemory | null {
  try {
    const raw = executionStorage.getItem(STORAGE_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { readonly mate?: unknown };
    return typeof parsed.mate === "string" && parsed.mate.length > 0 ? { mate: parsed.mate } : {};
  } catch {
    return null;
  }
}
