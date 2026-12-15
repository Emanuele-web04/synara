// FILE: useLocalVoiceDictation.ts
// Purpose: Reads on-device dictation status from the host and drives model downloads.
// Layer: Web hook
// Exports: useLocalVoiceDictation

import type { ServerLocalVoiceStatus } from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  isLocalVoiceDownloadActive,
  useLocalVoiceStatusStore,
  LOCAL_VOICE_STATUS_QUERY_KEY as STATUS_QUERY_KEY,
} from "~/localVoiceStatusStore";
import { readNativeApi } from "~/nativeApi";

const ACTIVE_DOWNLOAD_REFETCH_MS = 700;
const IDLE_REFETCH_MS = 15_000;

export interface LocalVoiceDictation {
  readonly status: ServerLocalVoiceStatus | null;
  readonly isLoading: boolean;
  readonly startDownload: (model?: string) => void;
  readonly cancelDownload: () => void;
  readonly isStartingDownload: boolean;
  readonly isCancelling: boolean;
  readonly downloadRequestFailed: boolean;
  readonly refresh: () => void;
}

/**
 * Status is polled while a download is running and rarely otherwise, so an idle
 * settings tab costs one request every 15s instead of a stream of them.
 */
export function useLocalVoiceDictation(enabled: boolean): LocalVoiceDictation {
  const api = readNativeApi();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: STATUS_QUERY_KEY,
    // Share each poll with the composer so readiness changes immediately.
    queryFn: useLocalVoiceStatusStore.getState().refresh,
    enabled,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchInterval: (query) =>
      isLocalVoiceDownloadActive(query.state.data) ? ACTIVE_DOWNLOAD_REFETCH_MS : IDLE_REFETCH_MS,
  });

  const refreshAfterMutation = () => {
    useLocalVoiceStatusStore.getState().clear();
    return client.invalidateQueries({ queryKey: STATUS_QUERY_KEY });
  };
  const startMutation = useMutation({
    mutationFn: async (model?: string) => {
      if (!api?.server?.prepareLocalVoiceModel) {
        throw new Error("This host cannot download dictation models.");
      }
      await api.server.prepareLocalVoiceModel(model ? { model } : {});
    },
    onSettled: refreshAfterMutation,
  });

  const cancelMutation = useMutation({
    mutationFn: async () => {
      if (!api?.server?.cancelLocalVoiceDownload) {
        throw new Error("This host cannot cancel the download.");
      }
      await api.server.cancelLocalVoiceDownload();
    },
    onSettled: refreshAfterMutation,
  });

  return {
    status: query.isFetchedAfterMount ? (query.data ?? null) : null,
    isLoading: query.isFetching && (!query.isFetchedAfterMount || !query.data),
    startDownload: (model) => startMutation.mutate(model),
    cancelDownload: () => cancelMutation.mutate(),
    isStartingDownload: startMutation.isPending,
    isCancelling: cancelMutation.isPending,
    downloadRequestFailed: isLocalVoiceDownloadActive(query.data)
      ? cancelMutation.isError
      : startMutation.isError,
    refresh: () => void query.refetch(),
  };
}

export function localVoiceDownloadPercent(status: ServerLocalVoiceStatus | null): number | null {
  if (status?.download.state !== "downloading") {
    return null;
  }
  const { downloadedBytes, totalBytes } = status.download;
  if (totalBytes <= 0) {
    return null;
  }
  return Math.min(100, Math.round((downloadedBytes / totalBytes) * 100));
}
