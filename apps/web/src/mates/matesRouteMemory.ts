import { executionStorage } from "../lib/hosts/executionStorage";

const STORAGE_KEY = "synara:mates-page:v1";

export interface MatesPageMemory {
  readonly mate?: string;
}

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
