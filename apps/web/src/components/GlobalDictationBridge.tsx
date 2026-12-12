// The primary desktop renderer owns capture. Electron owns the shortcut and
// verifies the original destination before inserting the transcript.
import { useEffect, useRef } from "react";

import { t } from "~/i18n";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import { useVoiceRecorder } from "~/lib/voiceRecorder";
import { ensureNativeApi } from "~/nativeApi";
import { requestVoiceTranscriptionUpload } from "~/wsNativeApi";
import { toastManager } from "./ui/toast";

function isLocalDesktopHost() {
  const url = new URL(window.desktopBridge?.getWsUrl() ?? "");
  return (
    readExecutionContext()?.remote === null &&
    ["ws:", "wss:"].includes(url.protocol) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  );
}

export default function GlobalDictationBridge({
  setEnabled,
}: {
  setEnabled: (enabled: boolean) => void;
}) {
  const { startRecording, stopRecording, cancelRecording, waveformLevels } = useVoiceRecorder();
  const recordingId = useRef<string | null>(null);
  useEffect(() => {
    const { onGlobalDictationCommand, setGlobalDictationEnabled, reportGlobalDictation } =
      window.desktopBridge ?? {};
    if (
      !onGlobalDictationCommand ||
      !setGlobalDictationEnabled ||
      !reportGlobalDictation ||
      readExecutionContext()?.remote !== null
    )
      return;
    let active: { id: string; controller: AbortController } | undefined;
    let disposed = false;

    function cancel() {
      active?.controller.abort();
      active = undefined;
      recordingId.current = null;
      void cancelRecording();
    }

    const unsubscribe = onGlobalDictationCommand(async ({ id, action }) => {
      if (action === "start") {
        if (active) return;
        active = { id, controller: new AbortController() };
      }
      if (active?.id !== id) return;
      const { signal } = active.controller;
      if (action === "cancel") {
        cancel();
        return;
      }
      try {
        if (action === "start") {
          if (!isLocalDesktopHost()) throw new Error("Local host unavailable");
          const { server } = ensureNativeApi();
          const [settings, status] = await Promise.all([
            server.getSettings(),
            server.getLocalVoiceStatus?.(),
          ]);
          if (signal.aborted) return;
          if (
            settings.voice.engine !== "on-device" ||
            !status?.available ||
            !status.models.some(
              (model) => model.id === status.selected.model && model.installed && model.verified,
            )
          ) {
            throw new Error("Local dictation unavailable");
          }
          await startRecording();
          if (signal.aborted) return;
          recordingId.current = id;
          if (
            !(await reportGlobalDictation({ id, phase: "recording" })) &&
            !signal.aborted &&
            recordingId.current === id
          )
            cancel();
          return;
        }
        if (recordingId.current !== id) {
          cancel();
          await reportGlobalDictation({ id, phase: "error" });
          return;
        }
        recordingId.current = null;
        const clips = await stopRecording();
        if (signal.aborted) return;
        if (!clips) throw new Error("Missing audio");
        if (!(await reportGlobalDictation({ id, phase: "processing" }))) {
          if (!signal.aborted) cancel();
          return;
        }
        const parts: string[] = [];
        for await (const clip of clips) {
          if (signal.aborted) return;
          // The dedicated endpoint rejects mode changes and older hosts.
          // No workspace, account, or target-app metadata is needed.
          if (!isLocalDesktopHost()) throw new Error("Local host unavailable");
          const result = await requestVoiceTranscriptionUpload(
            { ...clip, provider: "codex", cwd: ".", onDeviceOnly: true },
            signal,
          );
          if (result.engine !== "on-device") throw new Error("Unexpected transcription engine");
          parts.push(result.text);
        }
        if (signal.aborted) return;
        const text = parts.join(" ").trim();
        if (!text) throw new Error("Empty transcript");
        const inserted = await reportGlobalDictation({ id, phase: "done", text }).catch(
          () => false,
        );
        if (signal.aborted) return;
        active = undefined;
        if (!inserted) {
          toastManager.add({
            type: "warning",
            title: t("settings:dictationCopyTranscript"),
            timeout: 0,
            data: { copyItems: [{ label: t("settings:dictationCopyAction"), text }] },
          });
        }
      } catch {
        if (signal.aborted) return;
        cancel();
        void reportGlobalDictation({ id, phase: "error" }).catch(() => false);
        toastManager.add({ type: "error", title: t("settings:dictationExternalFailed") });
      }
    });
    void setGlobalDictationEnabled(true)
      .catch(() => false)
      .then((registered) => {
        if (!registered && !disposed) {
          setEnabled(false);
          toastManager.add({ type: "error", title: t("settings:dictationShortcutUnavailable") });
        }
      });
    return () => {
      disposed = true;
      unsubscribe();
      cancel();
      void setGlobalDictationEnabled(false).catch(() => false);
    };
  }, [startRecording, stopRecording, cancelRecording, setEnabled]);

  useEffect(() => {
    const id = recordingId.current;
    const level = waveformLevels.at(-1);
    if (id && level !== undefined) {
      void window.desktopBridge
        ?.reportGlobalDictation?.({ id, phase: "recording", level })
        .catch(() => false);
    }
  }, [waveformLevels]);
  return null;
}
