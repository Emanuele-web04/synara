// FILE: localVoiceStatusStore.ts
// Purpose: Shares the host's on-device dictation status with the composer without
//          requiring a query provider, and keeps it fresh while dictation is used.
// Layer: Web state store
// Exports: useLocalVoiceStatusStore, useLocalVoiceStatusSync, resetLocalVoiceStatusForTest

import type { ServerLocalVoiceStatus } from "@synara/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import { readNativeApi } from "~/nativeApi";

export const LOCAL_VOICE_STATUS_QUERY_KEY = ["server", "localVoice", "status"] as const;
const FRESH_FOR_MS = 10_000;
const IDLE_REFRESH_MS = 30_000;
const DOWNLOAD_REFRESH_MS = 1_000;

export const isLocalVoiceDownloadActive = (
  status: ServerLocalVoiceStatus | null | undefined,
): boolean =>
  status?.download.state === "downloading" ||
  status?.download.state === "verifying" ||
  status?.download.state === "loading";

interface LocalVoiceStatusState {
  status: ServerLocalVoiceStatus | null;
  fetchedAt: number;
  refresh: () => Promise<ServerLocalVoiceStatus | null>;
  clear: () => void;
}

let inFlight: Promise<ServerLocalVoiceStatus | null> | null = null;

export const useLocalVoiceStatusStore = create<LocalVoiceStatusState>()((set) => ({
  status: null,
  fetchedAt: 0,
  refresh: async () => {
    if (inFlight) {
      return inFlight;
    }
    const api = readNativeApi();
    const call = api?.server?.getLocalVoiceStatus;
    if (!call) {
      return null;
    }
    const request = call()
      .then((status) => {
        if (inFlight !== request) return null;
        set({ status, fetchedAt: Date.now() });
        return status;
      })
      .catch(() => {
        // Keep the last snapshot for the composer, but never authorize a
        // download from stale metadata when the host cannot answer.
        return null;
      })
      .finally(() => {
        if (inFlight === request) inFlight = null;
      });
    inFlight = request;
    return request;
  },
  clear: () => {
    // A status request launched before a settings save or download may still
    // resolve. Do not let it restore the previous model or clear a newer poll.
    inFlight = null;
    set({ status: null, fetchedAt: 0 });
  },
}));

/**
 * True when the host can transcribe on this machine right now. Dictation then
 * needs no provider session, so the composer stops asking for one.
 */
export function useOnDeviceDictationReady(selectedModel?: string): boolean {
  return useLocalVoiceStatusStore(
    ({ status }) =>
      status?.engine === "on-device" &&
      status.available &&
      (!selectedModel || status.selected.model === selectedModel) &&
      status.models.some(
        (model) => model.id === status.selected.model && model.installed && model.verified,
      ),
  );
}

/**
 * Mounted by the composer: refreshes a stale status on mount and polls faster
 * while a model is being prepared. Returns whether preparation is in progress.
 */
export function useLocalVoiceStatusSync(enabled = true): boolean {
  const refresh = useLocalVoiceStatusStore((state) => state.refresh);
  const fetchedAt = useLocalVoiceStatusStore((state) => state.fetchedAt);
  const downloading = useLocalVoiceStatusStore((state) => isLocalVoiceDownloadActive(state.status));

  useEffect(() => {
    if (!enabled) return;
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
  }, [enabled, downloading, fetchedAt, refresh]);
  return downloading;
}

export function resetLocalVoiceStatusForTest(): void {
  useLocalVoiceStatusStore.getState().clear();
}
