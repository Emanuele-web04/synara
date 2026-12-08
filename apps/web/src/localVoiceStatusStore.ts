// FILE: localVoiceStatusStore.ts
// Purpose: Shares the host's on-device dictation status with the composer without
//          requiring a query provider, and keeps it fresh while dictation is used.
// Layer: Web state store
// Exports: useLocalVoiceStatusStore, useLocalVoiceStatusSync, resetLocalVoiceStatusForTest

import type { ServerLocalVoiceStatus } from "@synara/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import { readNativeApi } from "~/nativeApi";

const FRESH_FOR_MS = 10_000;
const IDLE_REFRESH_MS = 30_000;
const DOWNLOAD_REFRESH_MS = 1_000;

interface LocalVoiceStatusState {
  status: ServerLocalVoiceStatus | null;
  fetchedAt: number;
  refresh: () => Promise<void>;
  clear: () => void;
}

let inFlight: Promise<void> | null = null;

export const useLocalVoiceStatusStore = create<LocalVoiceStatusState>()((set, get) => ({
  status: null,
  fetchedAt: 0,
  refresh: async () => {
    if (inFlight) {
      return inFlight;
    }
    const api = readNativeApi();
    const call = api?.server?.getLocalVoiceStatus;
    if (!call) {
      return;
    }
    inFlight = call()
      .then((status) => {
        set({ status, fetchedAt: Date.now() });
      })
      .catch(() => {
        // A host that cannot answer keeps the last status; the composer simply
        // stays on the provider-authenticated path it already knew.
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  },
  clear: () => set({ status: null, fetchedAt: 0 }),
}));

/**
 * True when the host can transcribe on this machine right now. Dictation then
 * needs no provider session, so the composer stops asking for one.
 */
export function useOnDeviceDictationReady(): boolean {
  return useLocalVoiceStatusStore(
    ({ status }) =>
      status?.engine === "on-device" &&
      status.available &&
      status.models.some((model) => model.id === status.selected.model && model.installed),
  );
}

/**
 * Mounted by the composer: refreshes a stale status on mount and polls faster
 * while a model download is reported. One fetch is in flight at a time.
 */
export function useLocalVoiceStatusSync(): void {
  const refresh = useLocalVoiceStatusStore((state) => state.refresh);
  const fetchedAt = useLocalVoiceStatusStore((state) => state.fetchedAt);
  const downloading = useLocalVoiceStatusStore(
    (state) =>
      state.status?.download.state === "downloading" ||
      state.status?.download.state === "verifying" ||
      state.status?.download.state === "loading",
  );

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    const tick = () => {
      if (cancelled) {
        return;
      }
      const { status, fetchedAt: lastFetchedAt } = useLocalVoiceStatusStore.getState();
      const interval = downloading ? DOWNLOAD_REFRESH_MS : IDLE_REFRESH_MS;
      const stale = Date.now() - lastFetchedAt >= (status ? interval : FRESH_FOR_MS);
      const run = stale ? refresh() : Promise.resolve();
      void run.finally(() => {
        if (!cancelled) {
          timer = window.setTimeout(tick, interval);
        }
      });
    };
    tick();
    return () => {
      cancelled = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [downloading, fetchedAt, refresh]);
}

export function resetLocalVoiceStatusForTest(): void {
  inFlight = null;
  useLocalVoiceStatusStore.getState().clear();
}
