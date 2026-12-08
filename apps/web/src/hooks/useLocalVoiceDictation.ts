// FILE: useLocalVoiceDictation.ts
// Purpose: Reads on-device dictation status from the host and drives model downloads.
// Layer: Web hook
// Exports: useLocalVoiceDictation

import type { ServerLocalVoiceStatus } from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { readNativeApi } from "~/nativeApi";

const STATUS_QUERY_KEY = ["server", "localVoice", "status"] as const;
const ACTIVE_DOWNLOAD_REFETCH_MS = 700;
const IDLE_REFETCH_MS = 15_000;

const isDownloading = (status: ServerLocalVoiceStatus | undefined): boolean =>
  status?.download.state === "downloading" ||
  status?.download.state === "verifying" ||
  status?.download.state === "loading";

export interface LocalVoiceDictation {
  readonly status: ServerLocalVoiceStatus | null;
  readonly isLoading: boolean;
  readonly startDownload: (model?: string) => void;
  readonly cancelDownload: () => void;
  readonly isStartingDownload: boolean;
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
    queryFn: async (): Promise<ServerLocalVoiceStatus | null> => {
      const call = api?.server?.getLocalVoiceStatus;
      if (!call) {
        return null;
      }
      return call();
    },
    enabled,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
    refetchInterval: (query) =>
      isDownloading(query.state.data ?? undefined) ? ACTIVE_DOWNLOAD_REFETCH_MS : IDLE_REFETCH_MS,
  });

  const startMutation = useMutation({
    mutationFn: async (model?: string) => {
      await api?.server?.prepareLocalVoiceModel?.(model ? { model } : {});
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: STATUS_QUERY_KEY });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async () => {
      await api?.server?.cancelLocalVoiceDownload?.();
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: STATUS_QUERY_KEY });
    },
  });

  return {
    status: query.data ?? null,
    isLoading: query.isLoading,
    startDownload: (model) => startMutation.mutate(model),
    cancelDownload: () => cancelMutation.mutate(),
    isStartingDownload: startMutation.isPending,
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
