// FILE: useComposerVoiceController.ts
// Purpose: Own the composer voice-note state machine for recording, cancellation, and transcription.
// Layer: Chat composer hook
// Depends on: useVoiceRecorder, ChatView voice helper logic, and the native API voice endpoint.

import {
  DEFAULT_SERVER_SETTINGS,
  type ProviderInstanceId,
  type ProviderKind,
  type ServerProviderStatus,
  type ThreadId,
  type VoiceSettings,
} from "@synara/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { joinDictationPieces, warmLocalDictation } from "~/lib/liveDictation";
import { useDictationPreferences } from "../../hooks/useDictationPreferences";
import type { Project } from "../../types";
import {
  formatVoiceRecordingDuration,
  isVoiceRecordingCancelledError,
  useVoiceRecorder,
} from "../../lib/voiceRecorder";
import { readNativeApi } from "../../nativeApi";
import { useLocalVoiceStatusSync, useOnDeviceDictationReady } from "../../localVoiceStatusStore";
import type { RefreshProviderStatusesNow } from "../../hooks/useProviderStatusRefresh";
import { toastManager, reportToastIssue } from "../ui/toast";
import { diagnosticIssueReason } from "../../lib/rendererErrorDiagnostics";
import {
  deriveComposerVoiceState,
  describeVoiceRecordingStartError,
  isVoiceAuthExpiredMessage,
  sanitizeVoiceErrorMessage,
} from "../ChatView.logic";

export interface ComposerVoiceFailureCopy {
  transcriptionFailedTitle: string;
  fallbackDescription: string;
  authExpiredTitle: string;
  authExpiredDescription: string;
  refreshActionLabel: string;
}

interface ComposerVoiceGuardDetails {
  readonly [key: string]: unknown;
}

export interface UseComposerVoiceControllerOptions {
  activeProject: Project | undefined;
  activeThreadId: ThreadId | null;
  threadId: ThreadId;
  selectedProvider: ProviderKind;
  selectedProviderInstanceId: ProviderInstanceId;
  voiceProviderInstanceId: ProviderInstanceId;
  activeProviderStatus: ServerProviderStatus | null;
  voice?: VoiceSettings | undefined;
  pendingUserInputCount: number;
  onTranscriptReady: (transcript: string) => void;
  refreshVoiceStatus: RefreshProviderStatusesNow;
  actionArmDelayMs?: number;
  failureCopy?: Partial<ComposerVoiceFailureCopy>;
  onGuardWarning?: (message: string, details: ComposerVoiceGuardDetails) => void;
}

export interface UseComposerVoiceControllerResult {
  isVoiceRecording: boolean;
  // The microphone is opening; nothing is recording yet.
  isVoiceStarting: boolean;
  // Recording, but the device has not delivered real audio yet.
  isVoiceWaitingForAudio: boolean;
  isVoiceTranscribing: boolean;
  voiceLiveText: string | null;
  voiceWaveformLevels: readonly number[];
  voiceRecordingDurationLabel: string;
  showVoiceNotesControl: boolean;
  voiceSetup: {
    onClose: () => void;
    onStart: (() => void) | null;
  } | null;
  startComposerVoiceRecording: () => Promise<void>;
  // Resolves true only when a current transcript reached onTranscriptReady.
  submitComposerVoiceRecording: () => Promise<boolean>;
  cancelComposerVoiceRecording: () => void;
}

const DEFAULT_FAILURE_COPY: ComposerVoiceFailureCopy = {
  transcriptionFailedTitle: "Voice transcription failed",
  fallbackDescription: "The voice note could not be transcribed.",
  authExpiredTitle: "Sign in to ChatGPT again",
  authExpiredDescription:
    "Voice transcription uses your ChatGPT session in Codex. That session was rejected, so sign in again there and retry.",
  refreshActionLabel: "Refresh status",
};

// Keeps the async transcription lifecycle out of ChatView so the component can stay UI-focused.
export function useComposerVoiceController(
  options: UseComposerVoiceControllerOptions,
): UseComposerVoiceControllerResult {
  const {
    activeProject,
    activeThreadId,
    threadId,
    selectedProvider,
    selectedProviderInstanceId,
    voiceProviderInstanceId,
    activeProviderStatus,
    voice = DEFAULT_SERVER_SETTINGS.voice,
    pendingUserInputCount,
    onTranscriptReady,
    refreshVoiceStatus,
    actionArmDelayMs: actionArmDelayMsProp,
    failureCopy: failureCopyOverrides,
    onGuardWarning,
  } = options;
  const voiceEngine = voice.engine;
  const actionArmDelayMs = actionArmDelayMsProp ?? 0;
  // On-device dictation needs no provider session, so its readiness is what
  // gates the composer when the host has a model installed.
  const [dictation] = useDictationPreferences();
  const preparingModel = useLocalVoiceStatusSync(voiceEngine !== "cloud");
  const onDeviceReady = useOnDeviceDictationReady(voice.model?.trim());
  const localVoiceReady = voiceEngine !== "cloud" && onDeviceReady;
  const cloudVoiceAllowed = voiceEngine !== "on-device";
  const {
    isRecording: isVoiceRecording,
    isStarting: isVoiceStarting,
    hasAudioSignal: hasVoiceAudioSignal,
    durationMs: voiceRecordingDurationMs,
    liveText: voiceLiveText,
    waveformLevels: voiceWaveformLevels,
    startRecording: startVoiceRecording,
    stopRecording: stopVoiceRecording,
    cancelRecording: cancelVoiceRecording,
  } = useVoiceRecorder();
  const [isVoiceTranscribing, setIsVoiceTranscribing] = useState(false);
  const [setupThreadId, setSetupThreadId] = useState<ThreadId | null>(null);
  const voiceTranscriptionRequestIdRef = useRef(0);
  const submissionRef = useRef<AbortController | null>(null);
  const startupRef = useRef<symbol | null>(null);
  const previewSettings = useRef<VoiceSettings | null>(null);
  // A status refresh can briefly clear readiness. Keep the original audio,
  // but never stitch together previews from different decoder settings.
  useLayoutEffect(() => {
    const original = previewSettings.current;
    if (original && original !== voice && JSON.stringify(original) !== JSON.stringify(voice)) {
      previewSettings.current = null;
    }
  }, [voice]);
  function invalidateSubmission() {
    startupRef.current = null;
    previewSettings.current = null;
    voiceTranscriptionRequestIdRef.current += 1;
    submissionRef.current?.abort();
    submissionRef.current = null;
    voiceRecordingStartedAtRef.current = null;
    return voiceTranscriptionRequestIdRef.current;
  }
  const voiceThreadIdRef = useRef(threadId);
  const voiceProviderRef = useRef<ProviderKind>(selectedProvider);
  const composerProviderInstanceRef = useRef<ProviderInstanceId>(selectedProviderInstanceId);
  const voiceProviderInstanceRef = useRef<ProviderInstanceId>(voiceProviderInstanceId);
  const recordingOnDeviceOnly = useRef(false);
  const voiceRecordingStartedAtRef = useRef<number | null>(null);
  const failureCopy = {
    ...DEFAULT_FAILURE_COPY,
    ...failureCopyOverrides,
  };
  // A transcription can resolve immediately after navigation commits, so stamp
  // its identity before passive effects and browser events can observe it.
  useLayoutEffect(() => {
    voiceThreadIdRef.current = threadId;
    voiceProviderRef.current = selectedProvider;
    composerProviderInstanceRef.current = selectedProviderInstanceId;
    voiceProviderInstanceRef.current = voiceProviderInstanceId;
  }, [threadId, selectedProvider, selectedProviderInstanceId, voiceProviderInstanceId]);

  const voiceRecordingDurationLabel = formatVoiceRecordingDuration(voiceRecordingDurationMs);
  const { canStartVoiceNotes, showVoiceNotesControl } = deriveComposerVoiceState({
    enabled: cloudVoiceAllowed ? activeProviderStatus?.enabled : false,
    available: activeProviderStatus?.available === true,
    authStatus: activeProviderStatus?.authStatus,
    voiceTranscriptionAvailable: activeProviderStatus?.voiceTranscriptionAvailable,
    localVoiceReady,
    isRecording: isVoiceRecording,
    isTranscribing: isVoiceTranscribing,
  });

  useEffect(() => {
    const invalidatedRequestId = invalidateSubmission();
    // The spinner reset rides the cancel promise so no state is written
    // synchronously inside the effect (keeps the hook compiler-eligible).
    void cancelVoiceRecording().finally(() => {
      if (voiceTranscriptionRequestIdRef.current === invalidatedRequestId) {
        setIsVoiceTranscribing(false);
      }
    });
  }, [
    cancelVoiceRecording,
    selectedProvider,
    selectedProviderInstanceId,
    threadId,
    voiceProviderInstanceId,
  ]);

  useEffect(
    () => () => {
      invalidateSubmission();
    },
    [],
  );

  useEffect(() => {
    if (canStartVoiceNotes || !isVoiceRecording || recordingOnDeviceOnly.current) {
      return;
    }
    onGuardWarning?.("cancelled active voice recording because voice became unavailable", {
      authStatus: activeProviderStatus?.authStatus ?? null,
      voiceTranscriptionAvailable: activeProviderStatus?.voiceTranscriptionAvailable ?? null,
      isVoiceRecording,
    });
    const invalidatedRequestId = invalidateSubmission();
    void cancelVoiceRecording().finally(() => {
      if (voiceTranscriptionRequestIdRef.current === invalidatedRequestId) {
        setIsVoiceTranscribing(false);
      }
    });
  }, [
    activeProviderStatus?.authStatus,
    activeProviderStatus?.voiceTranscriptionAvailable,
    canStartVoiceNotes,
    cancelVoiceRecording,
    isVoiceRecording,
    onGuardWarning,
  ]);

  const isVoiceActionArmed = () => {
    if (actionArmDelayMs <= 0 || voiceRecordingStartedAtRef.current === null) {
      return true;
    }
    const recordedForMs = Math.round(performance.now() - voiceRecordingStartedAtRef.current);
    if (recordedForMs < 0 || recordedForMs >= actionArmDelayMs) {
      return true;
    }
    onGuardWarning?.("ignored recorder action immediately after start", {
      recordedForMs,
    });
    return false;
  };

  const startComposerVoiceRecording = async () => {
    if (
      !activeProject ||
      isVoiceRecording ||
      isVoiceStarting ||
      isVoiceTranscribing ||
      startupRef.current ||
      submissionRef.current
    ) {
      return;
    }
    if (
      cloudVoiceAllowed &&
      !localVoiceReady &&
      activeProviderStatus?.authStatus === "unauthenticated"
    ) {
      toastManager.add({
        type: "error",
        title: "Sign in to ChatGPT in Codex before using voice notes.",
      });
      return;
    }
    // Hex may report installed files before the model has finished loading.
    if (!cloudVoiceAllowed && (!localVoiceReady || preparingModel) && pendingUserInputCount === 0) {
      setSetupThreadId(threadId);
      return;
    }
    if (!canStartVoiceNotes) {
      toastManager.add({
        type: "error",
        title: "Voice notes are not available yet.",
      });
      return;
    }
    if (pendingUserInputCount > 0) {
      toastManager.add({
        type: "error",
        title: "Answer plan questions before recording a voice note.",
      });
      return;
    }

    const startup = Symbol();
    startupRef.current = startup;
    try {
      // A setting change during capture must never widen consent for this clip.
      recordingOnDeviceOnly.current = voiceEngine === "on-device";
      previewSettings.current = recordingOnDeviceOnly.current ? voice : null;
      await startVoiceRecording(
        voiceEngine === "on-device"
          ? {
              showWords: dictation.showWords,
              model: voice.model,
              canDecode: () => previewSettings.current === voice,
              warmup: warmLocalDictation(readNativeApi()?.server),
            }
          : undefined,
      );
      if (startupRef.current !== startup) return;
      startupRef.current = null;
      voiceRecordingStartedAtRef.current = performance.now();
      if (cloudVoiceAllowed && !localVoiceReady) {
        const api = readNativeApi();
        void api?.server
          .prewarmVoice?.({
            provider: "codex",
            providerInstanceId: voiceProviderInstanceId,
            cwd: activeProject.cwd,
            ...(activeThreadId ? { threadId: activeThreadId } : {}),
          })
          .catch(() => undefined);
      }
    } catch (error) {
      if (startupRef.current !== startup) return;
      startupRef.current = null;
      previewSettings.current = null;
      if (isVoiceRecordingCancelledError(error)) {
        return;
      }
      const toastId = toastManager.add({
        type: "error",
        title: "Could not start recording",
        description: describeVoiceRecordingStartError(error),
      });
      reportToastIssue(toastId, {
        code: "voice.record.failed",
        reason: diagnosticIssueReason(error),
      });
    }
  };

  const submitComposerVoiceRecording = (): Promise<boolean> => {
    if (!activeProject || !isVoiceRecording || submissionRef.current) {
      return Promise.resolve(false);
    }
    if (!isVoiceActionArmed()) {
      return Promise.resolve(false);
    }

    const api = readNativeApi();
    if (!api) {
      toastManager.add({
        type: "error",
        title: "Voice transcription is unavailable right now.",
      });
      void cancelVoiceRecording();
      return Promise.resolve(false);
    }

    // React may not have committed the first Stop before a second shortcut
    // arrives. Claim this recording synchronously, before draining any audio.
    const submission = new AbortController();
    submissionRef.current = submission;
    setIsVoiceTranscribing(true);
    const startedAt = performance.now();
    let transcriptionStarted = false;
    const requestId = voiceTranscriptionRequestIdRef.current + 1;
    voiceTranscriptionRequestIdRef.current = requestId;
    const onDeviceOnly = recordingOnDeviceOnly.current || voiceEngine === "on-device";
    const requestThreadId = threadId;
    const requestProvider = selectedProvider;
    const requestProviderInstanceId = selectedProviderInstanceId;
    const requestVoiceProviderInstanceId = voiceProviderInstanceId;
    const isCurrentVoiceRequest = () =>
      voiceTranscriptionRequestIdRef.current === requestId &&
      voiceThreadIdRef.current === requestThreadId &&
      voiceProviderRef.current === requestProvider &&
      composerProviderInstanceRef.current === requestProviderInstanceId &&
      voiceProviderInstanceRef.current === requestVoiceProviderInstanceId;

    // Promise chain instead of async/try-catch-finally: React Compiler does
    // not yet support try/finally, and it would skip optimizing this hook.
    return stopVoiceRecording()
      .then(async (clips) => {
        if (!isCurrentVoiceRequest()) {
          return false;
        }
        const transcript: string[] = typeof clips === "string" ? [clips] : [];
        let announcedFallback = false;
        for await (const clip of typeof clips === "string" ? [] : (clips ?? [])) {
          if (!isCurrentVoiceRequest()) {
            return false;
          }
          transcriptionStarted = true;
          const result = await api.server.transcribeVoice(
            {
              provider: "codex",
              providerInstanceId: requestVoiceProviderInstanceId,
              cwd: activeProject.cwd,
              ...(activeThreadId ? { threadId: activeThreadId } : {}),
              ...clip,
              ...(onDeviceOnly ? { onDeviceOnly: true } : {}),
            },
            { signal: submission.signal },
          );
          if (!isCurrentVoiceRequest()) {
            return false;
          }
          if (result.fallbackReason && !announcedFallback) {
            announcedFallback = true;
            toastManager.add({
              type: "warning",
              title: "Transcribed with ChatGPT",
              description:
                "On-device dictation was unavailable, so this recording was uploaded for transcription.",
            });
          }
          transcript.push(result.text);
        }
        if (!isCurrentVoiceRequest()) {
          return false;
        }
        const text = joinDictationPieces(transcript);
        // Enter can submit the entire existing draft on success.
        if (!text) {
          toastManager.add({ type: "warning", title: "No audio was captured." });
          return false;
        }
        onTranscriptReady(text);
        return true;
      })
      .catch((error: unknown) => {
        if (!isCurrentVoiceRequest()) {
          return false;
        }

        const description =
          error instanceof Error
            ? sanitizeVoiceErrorMessage(error.message)
            : failureCopy.fallbackDescription;
        const authExpired = !onDeviceOnly && isVoiceAuthExpiredMessage(description);
        if (authExpired) {
          void refreshVoiceStatus();
        }
        const toastId = toastManager.add({
          type: "error",
          title: authExpired ? failureCopy.authExpiredTitle : failureCopy.transcriptionFailedTitle,
          description: authExpired ? failureCopy.authExpiredDescription : description,
          ...(authExpired
            ? {
                actionProps: {
                  children: failureCopy.refreshActionLabel,
                  onClick: () => {
                    void refreshVoiceStatus();
                  },
                },
              }
            : {}),
        });
        reportToastIssue(toastId, {
          code: transcriptionStarted ? "voice.transcribe.failed" : "voice.record.failed",
          reason: authExpired ? "auth" : diagnosticIssueReason(error),
          durationMs: performance.now() - startedAt,
        });
        return false;
      })
      .finally(() => {
        if (submissionRef.current === submission) submissionRef.current = null;
        if (isCurrentVoiceRequest()) {
          previewSettings.current = null;
          voiceRecordingStartedAtRef.current = null;
          setIsVoiceTranscribing(false);
        }
      });
  };

  const cancelComposerVoiceRecording = () => {
    if (!isVoiceActionArmed()) {
      return;
    }
    invalidateSubmission();
    setIsVoiceTranscribing(false);
    void cancelVoiceRecording();
  };

  return {
    isVoiceRecording,
    isVoiceStarting,
    isVoiceWaitingForAudio: isVoiceRecording && !hasVoiceAudioSignal,
    isVoiceTranscribing,
    voiceLiveText,
    voiceWaveformLevels,
    voiceRecordingDurationLabel,
    // The mic also opens setup. Keep recording gated on actual readiness.
    showVoiceNotesControl: showVoiceNotesControl || !cloudVoiceAllowed,
    voiceSetup:
      setupThreadId === threadId && !cloudVoiceAllowed
        ? {
            onClose: () => setSetupThreadId(null),
            onStart: localVoiceReady
              ? () => {
                  setSetupThreadId(null);
                  void startComposerVoiceRecording();
                }
              : null,
          }
        : null,
    startComposerVoiceRecording,
    submitComposerVoiceRecording,
    cancelComposerVoiceRecording,
  };
}
