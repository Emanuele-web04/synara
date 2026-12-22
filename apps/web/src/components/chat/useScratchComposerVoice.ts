import type { ThreadId } from "@synara/contracts";
import { useMemo } from "react";

import { getProviderInstanceOptions, useAppSettings } from "~/appSettings";
import { useRefreshProviderStatusesNow } from "~/hooks/useProviderStatusRefresh";
import { useProviderStatusesForLocalConfig } from "~/hooks/useProviderStatusesForLocalConfig";
import { resolveVoiceTranscriptionTarget } from "~/lib/providerAvailability";
import { newThreadId } from "~/lib/utils";
import type { Project } from "~/types";
import { useComposerVoiceController } from "./useComposerVoiceController";

export function useScratchComposerVoice(input: {
  readonly project: Project | undefined;
  readonly onTranscript: (transcript: string) => void;
}) {
  const scratchThreadId = useMemo<ThreadId>(() => newThreadId(), []);
  const { settings } = useAppSettings();
  const providerInstances = useMemo(() => getProviderInstanceOptions(settings), [settings]);
  const providerStatuses = useProviderStatusesForLocalConfig();
  const refreshProviderStatuses = useRefreshProviderStatusesNow();
  // Voice notes are transcribed on the Codex ChatGPT session whatever the text is for.
  const voiceProviderTarget = useMemo(
    () =>
      resolveVoiceTranscriptionTarget({
        statuses: providerStatuses,
        providerInstances,
        selectedProvider: "codex",
        selectedProviderInstanceId: "codex",
      }),
    [providerInstances, providerStatuses],
  );
  return useComposerVoiceController({
    activeProject: input.project,
    activeThreadId: null,
    threadId: scratchThreadId,
    selectedProvider: "codex",
    selectedProviderInstanceId: "codex",
    voiceProviderInstanceId: voiceProviderTarget?.instanceId ?? "codex",
    activeProviderStatus: voiceProviderTarget?.status ?? null,
    pendingUserInputCount: 0,
    onTranscriptReady: input.onTranscript,
    refreshVoiceStatus: refreshProviderStatuses,
  });
}
