// The primary desktop renderer owns capture. Electron owns the shortcut and
// verifies the original destination before inserting the transcript.
import { useEffect, useEffectEvent, useRef } from "react";

import { joinDictationPieces, warmLocalDictation } from "~/lib/liveDictation";
import { useDictationPreferences } from "~/hooks/useDictationPreferences";
import { t } from "~/i18n";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import { useVoiceRecorder } from "~/lib/voiceRecorder";
import { ensureNativeApi } from "~/nativeApi";
import { requestVoiceTranscriptionUpload } from "~/lib/voiceUpload";
import { toastManager } from "./ui/toast";

function isLocalDesktopHost() {
  const address = window.desktopBridge?.getWsUrl();
  if (!address || !URL.canParse(address)) return false;
  const url = new URL(address);
  return (
    readExecutionContext()?.remote === null &&
    ["ws:", "wss:"].includes(url.protocol) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  );
}

// Resolve theme variables once at capture, including oklch and color-mix.
// Send only opaque RGB values and the user's UI size to the passive panel.
function readOverlayTheme() {
  const style = getComputedStyle(document.documentElement);
  const context = document.createElement("canvas").getContext("2d");
  const color = (name: string, fallback: string) => {
    const value = style.getPropertyValue(name).trim();
    if (!value || !context || !CSS.supports("color", value)) return fallback;
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    return (
      "#" +
      Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3), (v) =>
        v.toString(16).padStart(2, "0"),
      ).join("")
    );
  };
  return {
    background: color("--popover", "#171719"),
    foreground: color("--popover-foreground", "#fafafa"),
    accent: color("--info", "#869dff"),
    fontSize: parseFloat(style.getPropertyValue("--app-font-size-ui-sm")) || 13,
  };
}

export default function GlobalDictationBridge({
  setEnabled,
}: {
  setEnabled: (enabled: boolean) => void;
}) {
  const [{ shortcut, showWords }] = useDictationPreferences();
  const { liveText, startRecording, stopRecording, cancelRecording, waveformLevels } =
    useVoiceRecorder();
  const recordingId = useRef<string | null>(null);
  // Re-decoding preferences creates a new shortcut object even for a display
  // change. Only a different accelerator should tear down an active recording.
  const accelerator = JSON.stringify(shortcut);
  const preferences = useEffectEvent(() => ({ shortcut, showWords }));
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
      if (action === "composer") return;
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
          await startRecording({
            showWords: preferences().showWords,
            model: status.selected.model,
            canDecode: isLocalDesktopHost,
            warmup: warmLocalDictation(server),
          });
          if (signal.aborted) return;
          recordingId.current = id;
          if (
            !(await reportGlobalDictation({ id, phase: "recording", theme: readOverlayTheme() })) &&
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
        if (!isLocalDesktopHost()) throw new Error("Local host unavailable");
        const parts: string[] = typeof clips === "string" ? [clips] : [];
        for await (const clip of typeof clips === "string" ? [] : clips) {
          if (signal.aborted) return;
          // The dedicated endpoint rejects mode changes and older hosts.
          // No workspace, account, or target-app metadata is needed.
          if (!isLocalDesktopHost()) throw new Error("Local host unavailable");
          const result = await requestVoiceTranscriptionUpload(
            { ...clip, provider: "codex", cwd: ".", onDeviceOnly: true },
            signal,
          );
          parts.push(result.text);
        }
        if (signal.aborted) return;
        const text = joinDictationPieces(parts);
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
    void setGlobalDictationEnabled(true, preferences().shortcut)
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
  }, [startRecording, stopRecording, cancelRecording, setEnabled, accelerator]);

  useEffect(() => {
    const id = recordingId.current;
    const level = waveformLevels.at(-1);
    if (id && level !== undefined) {
      void window.desktopBridge
        ?.reportGlobalDictation?.({ id, phase: "recording", level })
        .catch(() => false);
    }
  }, [waveformLevels]);
  useEffect(() => {
    const id = recordingId.current;
    if (id && liveText && showWords)
      void window.desktopBridge
        ?.reportGlobalDictation?.({ id, phase: "recording", preview: liveText.slice(-512) })
        .catch(() => false);
  }, [liveText, showWords]);
  return null;
}
