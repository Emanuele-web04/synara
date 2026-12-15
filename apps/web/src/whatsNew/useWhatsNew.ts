import { Schema } from "effect";
import { useEffect, useRef, useState } from "react";

import { APP_VERSION } from "../branding";
import { useAnnouncementSheetSlot } from "../components/announcementSheetSlot";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useStore } from "../store";
import {
  compareVersions,
  resolveWhatsNewState,
  type WhatsNewEntry,
  type WhatsNewInputs,
  type WhatsNewState,
} from "./logic";

const WHATS_NEW_STORAGE_KEY = "synara:whats-new:v1";
// Keep the ~342 KB release-notes catalog off the critical startup path until
// the workspace has hydrated and painted.
const WHATS_NEW_LOAD_AFTER_HYDRATION_DELAY_MS = 1_000;

const WhatsNewStorageSchema = Schema.Struct({
  lastSeenVersion: Schema.NullOr(Schema.String),
});
type WhatsNewStorage = typeof WhatsNewStorageSchema.Type;

const INITIAL_STORAGE: WhatsNewStorage = { lastSeenVersion: null };

export interface UseWhatsNewResult {
  readonly currentEntry: WhatsNewEntry | null;
  readonly allEntries: readonly WhatsNewEntry[];
  readonly currentVersion: string;
  readonly isPopoutVisible: boolean;
  readonly isDialogOpen: boolean;
  readonly openDialog: () => void;
  readonly dismissPopout: () => void;
  readonly onDialogOpenChange: (open: boolean) => void;
}

// Module scope: React Compiler cannot compile a hook that contains a dynamic import.
function loadWhatsNewEntries(): Promise<readonly WhatsNewEntry[]> {
  return import("./entries").then(({ WHATS_NEW_ENTRIES }) => WHATS_NEW_ENTRIES);
}

export function useWhatsNew(options?: {
  readonly entries?: readonly WhatsNewEntry[];
  readonly currentVersion?: string;
}): UseWhatsNewResult {
  const providedEntries = options?.entries;
  const currentVersion = options?.currentVersion ?? APP_VERSION;

  const [storage, setStorage] = useLocalStorage(
    WHATS_NEW_STORAGE_KEY,
    INITIAL_STORAGE,
    WhatsNewStorageSchema,
  );

  // Snapshot the decision once per mount so acknowledging the dialog does not flip the UI while animations run.
  const [initialLastSeenVersion] = useState(() => storage.lastSeenVersion);
  const needsAsyncEntries =
    providedEntries === undefined &&
    initialLastSeenVersion !== null &&
    compareVersions(currentVersion, initialLastSeenVersion) > 0;
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const [loadedEntries, setLoadedEntries] = useState<readonly WhatsNewEntry[] | null>(null);

  useEffect(() => {
    if (!needsAsyncEntries || !threadsHydrated || loadedEntries !== null) return;
    let cancelled = false;
    let idleCallbackId: number | null = null;
    const loadEntries = () => {
      void loadWhatsNewEntries()
        .then((entries) => {
          if (!cancelled) setLoadedEntries(entries);
        })
        // A failed chunk load leaves the popout hidden; the next launch tries again.
        .catch(() => undefined);
    };
    const timeoutId = setTimeout(() => {
      if (typeof requestIdleCallback === "function") {
        idleCallbackId = requestIdleCallback(loadEntries, { timeout: 2_000 });
        return;
      }
      loadEntries();
    }, WHATS_NEW_LOAD_AFTER_HYDRATION_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
      if (idleCallbackId !== null && typeof cancelIdleCallback === "function") {
        cancelIdleCallback(idleCallbackId);
      }
    };
  }, [needsAsyncEntries, threadsHydrated, loadedEntries]);

  const effectiveEntries = providedEntries ?? loadedEntries;
  const initialState: WhatsNewState =
    effectiveEntries === null
      ? initialLastSeenVersion === null
        ? { kind: "silent-bootstrap", nextLastSeenVersion: currentVersion }
        : { kind: "noop" }
      : resolveWhatsNewState({
          entries: effectiveEntries,
          currentVersion,
          lastSeenVersion: initialLastSeenVersion,
        } satisfies WhatsNewInputs);

  const [dismissed, setDismissed] = useState(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const isPopoutVisible = !dismissed && initialState.kind === "show";
  // Queuing never marks notes seen; only the explicit dismissal and close handlers acknowledge them.
  const { open } = useAnnouncementSheetSlot(isPopoutVisible || isDialogOpen);

  // Ref-guarded once per mount: initialState and setStorage identities are unstable and a re-run would loop setStorage.
  const silentBootstrapDoneRef = useRef(false);
  const silentBootstrapVersion =
    initialState.kind === "silent-bootstrap" ? initialState.nextLastSeenVersion : null;
  useEffect(() => {
    if (silentBootstrapDoneRef.current || silentBootstrapVersion === null) {
      return;
    }
    silentBootstrapDoneRef.current = true;
    setStorage({ lastSeenVersion: silentBootstrapVersion });
  }, [silentBootstrapVersion, setStorage]);

  const currentEntry: WhatsNewEntry | null =
    initialState.kind === "show" ? initialState.currentEntry : null;

  const allEntries: readonly WhatsNewEntry[] =
    initialState.kind === "show" ? initialState.allEntries : [];

  const markSeen = () => {
    if (initialState.kind === "show") {
      setStorage({ lastSeenVersion: initialState.nextLastSeenVersion });
    }
  };

  const openDialog = () => {
    setIsDialogOpen(true);
  };

  const dismissPopout = () => {
    setDismissed(true);
    markSeen();
  };

  const onDialogOpenChange = (open: boolean) => {
    setIsDialogOpen(open);
    if (!open) {
      setDismissed(true);
      markSeen();
    }
  };

  return {
    currentEntry,
    allEntries,
    currentVersion,
    isPopoutVisible: open && isPopoutVisible && !isDialogOpen,
    isDialogOpen: open && isDialogOpen,
    openDialog,
    dismissPopout,
    onDialogOpenChange,
  };
}
