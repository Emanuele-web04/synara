// FILE: DictationSettingsSection.tsx
// Purpose: Settings for built-in dictation: engine, model download, language, vocabulary.
// Layer: Settings view
// Exports: DictationSettingsSection

import { DEFAULT_SERVER_SETTINGS, VOICE_ENGINE_MODES, type VoiceSettings } from "@synara/contracts";
import {
  HEX_MODEL_CATALOG,
  DEFAULT_HEX_MODEL,
  hexLanguageChoices,
  resolveHexLanguage,
  languageDisplayName,
  findHexModel,
  recommendHexModel,
} from "@synara/hex-stt/modelCatalog";
import {
  VOCABULARY_BOOSTS,
  MAX_VOCABULARY_ENTRIES,
  formatVocabularyText,
  parseVocabularyText,
} from "@synara/hex-stt/vocabulary";
import { useEffect, useState } from "react";

import { type AppSettingsBinding, useGlobalDictationEnabled } from "~/appSettings";
import { DebouncedSettingTextInput } from "~/components/settings/DebouncedSettingTextInput";
import {
  SettingsSegmentedControl,
  SettingResetButton,
  SettingsSelectControl,
} from "~/components/settings/SettingControls";
import { SettingsRow, SettingsSection } from "~/components/settings/SettingsPanelPrimitives";
import { useDictationPreferences } from "~/hooks/useDictationPreferences";
import { ShortcutKbd } from "../ui/kbd";
import { UsageProgressTrack } from "../UsageProgressTrack";
import { CircleCheckIcon } from "~/lib/icons";
import { shortcutFromKeyboardEvent } from "~/lib/keybindingCapture";
import { formatShortcutLabel, suspendShortcutDispatch } from "~/keybindings";
import { isMacNavigatorPlatform } from "~/lib/utils";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import { Switch } from "~/components/ui/switch";
import { SelectItem } from "~/components/ui/select";
import { Button } from "~/components/ui/button";
import { useLocalVoiceDictation, localVoiceDownloadPercent } from "~/hooks/useLocalVoiceDictation";
import { useTranslation } from "~/i18n";

// Desktop accelerators belong to this installation and are independent of
// server command bindings. Reuse their physical-key capture and keycaps.
function DictationShortcut() {
  const { t } = useTranslation();
  const [prefs, save] = useDictationPreferences();
  const [recording, setRecording] = useState(false);
  useEffect(() => (recording ? suspendShortcutDispatch() : undefined), [recording]);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={t("settings:dictationChangeShortcut", {
        shortcut: formatShortcutLabel(prefs.shortcut, "MacIntel"),
      })}
      aria-pressed={recording}
      onClick={() => setRecording(!recording)}
      onBlur={() => setRecording(false)}
      onKeyDown={(event) => {
        if (!recording || event.key === "Tab") return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") {
          setRecording(false);
          return;
        }
        const shortcut = shortcutFromKeyboardEvent(event.nativeEvent, "MacIntel");
        if (!shortcut || event.repeat || !/^[a-z0-9]$/u.test(shortcut.key)) return;
        if (
          !(shortcut.ctrlKey || shortcut.modKey) ||
          !(shortcut.altKey || shortcut.shiftKey || (shortcut.ctrlKey && shortcut.modKey))
        )
          return;
        save({ ...prefs, shortcut });
        setRecording(false);
      }}
    >
      {recording ? (
        <span role="status">{t("settings:dictationPressKeys")}</span>
      ) : (
        <ShortcutKbd shortcutLabel={formatShortcutLabel(prefs.shortcut, "MacIntel")} />
      )}
    </Button>
  );
}

const DEFAULT_VOICE = DEFAULT_SERVER_SETTINGS.voice;

function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes <= 0) {
    return "";
  }
  if (bytes >= 1_000_000_000) {
    return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  }
  return `${Math.round(bytes / 1_000_000)} MB`;
}

/** Vocabulary is edited as text and saved as parsed entries on blur. */
function VocabularyEditor({
  voice,
  onSave,
}: {
  readonly voice: VoiceSettings;
  readonly onSave: (entries: VoiceSettings["vocabulary"]) => void;
}) {
  const { t } = useTranslation();
  const saved = formatVocabularyText(voice.vocabulary);
  const [draft, setDraft] = useState(saved);
  useEffect(() => {
    setDraft(saved);
  }, [saved]);
  return (
    <>
      <textarea
        id="setting-dictation-vocabulary-input"
        className="mt-2 min-h-24 w-full rounded-lg border border-border bg-background px-3 py-2 text-ui-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
        aria-label={t("settings:dictationVocabularyAria")}
        placeholder={t("settings:dictationVocabularyPlaceholder")}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        spellCheck={false}
        aria-describedby="dictation-terms-count"
        onBlur={() => {
          const entries = parseVocabularyText(draft);
          const normalized = formatVocabularyText(entries);
          setDraft(normalized);
          if (normalized !== saved) onSave(entries);
        }}
      />
      <div
        className="mt-1 text-end text-ui-xs tabular-nums text-muted-foreground"
        id="dictation-terms-count"
      >
        {t("settings:dictationTermCount", {
          used: parseVocabularyText(draft).length,
          limit: MAX_VOCABULARY_ENTRIES,
        })}
      </div>
    </>
  );
}

export function DictationSettingsSection({ settings, updateSettings }: AppSettingsBinding) {
  const { t } = useTranslation();
  const voice = { ...DEFAULT_VOICE, ...settings.voice };
  const [prefs, savePrefs] = useDictationPreferences();
  const [globalDictation, setGlobalDictation] = useGlobalDictationEnabled();
  const {
    status,
    startDownload,
    cancelDownload,
    isStartingDownload,
    isLoading,
    isCancelling,
    downloadRequestFailed,
    refresh,
  } = useLocalVoiceDictation(voice.engine !== "cloud");
  const percent = localVoiceDownloadPercent(status);
  const selectedModelId =
    voice.model.trim() ||
    status?.selected.model ||
    recommendHexModel(voice.language, status?.models).id;
  const selected = findHexModel(selectedModelId);
  const nanoSelected = selectedModelId === DEFAULT_HEX_MODEL;
  const choices = selected ? hexLanguageChoices(selected) : [""];
  const language = resolveHexLanguage(selected, voice.language);
  const languageValue = language === "auto" ? "" : language;
  const liveModel = status?.models.find((model) => model.id === selectedModelId);
  const installed = liveModel?.installed && liveModel.verified;
  const failure =
    status?.download.state === "failed" && status.download.model === selectedModelId
      ? status.download
      : null;
  const downloading = status?.download.state === "downloading";
  const busy =
    downloading || status?.download.state === "verifying" || status?.download.state === "loading";
  const updateVoice = (patch: Partial<VoiceSettings>) => {
    updateSettings({ voice: { ...voice, ...patch } });
  };

  const statusText = (() => {
    if (!status) {
      return t(isLoading ? "settings:dictationChecking" : "chat:dictationSetupUnavailable");
    }
    if (!status.available) {
      return status.unavailableReason ?? t("settings:dictationEngineUnavailable");
    }
    if (downloadRequestFailed) return t("chat:dictationSetupError");
    if (failure) {
      return t("settings:dictationDownloadFailed", { message: failure.message });
    }
    if (status.download.state === "verifying") {
      return t("settings:dictationVerifying");
    }
    if (status.download.state === "loading") return t("chat:dictationSetupLoading");
    if (downloading) {
      return percent === null
        ? t("chat:dictationSetupDownloading")
        : t("settings:dictationDownloading", { percent });
    }
    if (!status.verified) {
      // A helper from PATH or a custom build still works; say so rather than
      // implying the pinned, verified engine.
      return t("settings:dictationEngineUnverified", { version: status.version ?? "" });
    }
    if (installed)
      return t("settings:dictationModelReady", {
        size: formatBytes(liveModel.downloadBytes || selected?.downloadBytes || null),
      });
    if (selected && liveModel)
      return t("settings:dictationModelSize", {
        size: formatBytes(liveModel.downloadBytes || selected.downloadBytes),
      });
    return status.version
      ? t("settings:dictationEngineReadyVersioned", { version: status.version })
      : t("settings:dictationEngineReady");
  })();

  return (
    <SettingsSection title="settings:dictation">
      <SettingsRow
        id="setting-dictation-engine"
        title="settings:dictationEngine"
        description="settings:dictationEngineDescription"
        resetAction={
          voice.engine !== DEFAULT_VOICE.engine ? (
            <SettingResetButton
              label={t("settings:dictationEngine")}
              onClick={() => updateVoice({ engine: DEFAULT_VOICE.engine })}
            />
          ) : null
        }
        control={
          <SettingsSelectControl
            value={voice.engine}
            onValueChange={(value) => {
              const next = VOICE_ENGINE_MODES.find((mode) => mode === value);
              if (next) {
                if (next !== "on-device" && globalDictation) setGlobalDictation(false);
                updateVoice({ engine: next });
              }
            }}
            ariaLabel={t("settings:dictationEngine")}
            valueContent={t(`settings:dictationEngine_${voice.engine}`)}
          >
            {VOICE_ENGINE_MODES.map((mode) => (
              <SelectItem hideIndicator key={mode} value={mode}>
                {t(`settings:dictationEngine_${mode}`)}
              </SelectItem>
            ))}
          </SettingsSelectControl>
        }
      />

      {voice.engine !== "cloud" && (
        <>
          <SettingsRow
            id="setting-dictation-model"
            title="settings:dictationModel"
            description={
              selected
                ? t("settings:dictationModel_" + selected.id, {
                    defaultValue: selected.description,
                  })
                : t("settings:dictationModelDescription")
            }
            status={
              <div className="flex flex-col gap-1" role="status">
                <span className="flex items-center gap-1.5">
                  {installed && status?.verified && !busy && !downloadRequestFailed && !failure ? (
                    <CircleCheckIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-success"
                    />
                  ) : null}
                  {statusText}
                </span>
                {percent !== null ? (
                  <UsageProgressTrack
                    label={t("settings:dictationModelDownload")}
                    remainingPercent={percent}
                    className="h-1 max-w-48"
                    fillClassName="bg-primary motion-reduce:transition-none"
                    markerClassName="bg-primary"
                  />
                ) : null}
              </div>
            }
            control={
              <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
                <SettingsSelectControl
                  triggerClassName="min-w-0 flex-1 sm:w-60 sm:flex-none"
                  value={selectedModelId}
                  disabled={!status?.available || busy || isStartingDownload}
                  onValueChange={(value) => {
                    const next = HEX_MODEL_CATALOG.find((model) => model.id === value);
                    if (next) {
                      const resetLanguage = !hexLanguageChoices(next).includes(voice.language);
                      updateVoice({ model: next.id, ...(resetLanguage ? { language: "" } : {}) });
                    }
                  }}
                  ariaLabel={t("settings:dictationModel")}
                  valueContent={selected?.name ?? t("settings:dictationModelDefault")}
                >
                  {HEX_MODEL_CATALOG.map((model) => (
                    <SelectItem
                      hideIndicator
                      key={model.id}
                      value={model.id}
                      disabled={!status?.models.some((entry) => entry.id === model.id)}
                    >
                      <span className="flex w-full items-center justify-between gap-4 text-ui-sm">
                        <span>{model.name}</span>
                        <span className="text-ui-xs text-muted-foreground">
                          {status?.models.some(
                            (entry) => entry.id === model.id && entry.installed && entry.verified,
                          )
                            ? t("settings:dictationInstalled")
                            : formatBytes(model.downloadBytes)}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SettingsSelectControl>
                {!status && !isLoading ? (
                  <Button size="sm" variant="ghost" onClick={refresh}>
                    {t("common:common_retry")}
                  </Button>
                ) : busy ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={isCancelling}
                    onClick={cancelDownload}
                  >
                    {t("settings:dictationDownloadCancel")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant={installed ? "ghost" : "default"}
                    disabled={!status?.available || !liveModel || !selected || isStartingDownload}
                    onClick={() => startDownload(selectedModelId)}
                  >
                    {installed
                      ? t("settings:dictationModelReinstall")
                      : t("settings:dictationModelDownload")}
                  </Button>
                )}
              </div>
            }
          />

          <SettingsRow
            id="setting-dictation-language"
            title="settings:dictationLanguage"
            description={
              selected && !selected.acceptsLanguageHint
                ? t("settings:dictationDetectOnly", {
                    languages: selected.languages.map(languageDisplayName).join(", "),
                  })
                : "settings:dictationLanguageDescription"
            }
            resetAction={
              voice.language !== DEFAULT_VOICE.language ? (
                <SettingResetButton
                  label={t("settings:dictationLanguage")}
                  onClick={() => updateVoice({ language: DEFAULT_VOICE.language })}
                />
              ) : null
            }
            control={
              <SettingsSelectControl
                value={languageValue}
                disabled={choices.length === 1 || busy}
                onValueChange={(value) => updateVoice({ model: selectedModelId, language: value })}
                ariaLabel={t("settings:dictationLanguage")}
                valueContent={
                  languageValue
                    ? languageDisplayName(languageValue)
                    : t("settings:dictationLanguageAuto")
                }
              >
                {choices.map((code) => (
                  <SelectItem hideIndicator key={code || "auto"} value={code}>
                    {code ? languageDisplayName(code) : t("settings:dictationLanguageAuto")}
                  </SelectItem>
                ))}
              </SettingsSelectControl>
            }
          />

          {voice.engine === "on-device" && (
            <SettingsRow
              id="setting-dictation-display"
              title="settings:dictationDisplay"
              description="settings:dictationDisplayDescription"
              control={
                <SettingsSegmentedControl
                  value={prefs.showWords ? "words" : "bars"}
                  onValueChange={(value) => savePrefs({ ...prefs, showWords: value === "words" })}
                  ariaLabel={t("settings:dictationDisplay")}
                  options={[
                    { value: "words", label: "settings:dictationWords" },
                    { value: "bars", label: "settings:dictationBars" },
                  ]}
                />
              }
            />
          )}
          {window.desktopBridge?.onGlobalDictationCommand &&
            !readWorkspaceFrame() &&
            isMacNavigatorPlatform() && (
              <SettingsRow
                id="setting-dictation-global"
                title="settings:dictationShortcut"
                description="settings:dictationShortcutDescription"
                control={
                  <>
                    <DictationShortcut />
                    <Switch
                      aria-label={t("settings:dictationShortcut")}
                      checked={globalDictation}
                      disabled={
                        !globalDictation &&
                        (voice.engine !== "on-device" || !status?.available || !installed || busy)
                      }
                      onCheckedChange={setGlobalDictation}
                    />
                  </>
                }
              />
            )}

          <SettingsRow
            id="setting-dictation-vocabulary"
            title="settings:dictationVocabulary"
            description={
              nanoSelected
                ? "settings:dictationVocabularyNano"
                : "settings:dictationVocabularyDescription"
            }
          >
            <VocabularyEditor
              voice={voice}
              onSave={(entries) => updateVoice({ vocabulary: [...entries] })}
            />
          </SettingsRow>
          {!nanoSelected && (
            <SettingsRow
              id="setting-dictation-vocabulary-boost"
              title="settings:dictationVocabularyBoost"
              description="settings:dictationVocabularyBoostDescription"
              resetAction={
                voice.vocabularyBoost !== DEFAULT_VOICE.vocabularyBoost ? (
                  <SettingResetButton
                    label={t("settings:dictationVocabularyBoost")}
                    onClick={() => updateVoice({ vocabularyBoost: DEFAULT_VOICE.vocabularyBoost })}
                  />
                ) : null
              }
              control={
                <SettingsSelectControl
                  value={voice.vocabularyBoost}
                  onValueChange={(value) => {
                    const next = VOCABULARY_BOOSTS.find((boost) => boost === value);
                    if (next) updateVoice({ vocabularyBoost: next });
                  }}
                  ariaLabel={t("settings:dictationVocabularyBoost")}
                  valueContent={t(`settings:dictationVocabularyBoost_${voice.vocabularyBoost}`)}
                >
                  {VOCABULARY_BOOSTS.map((boost) => (
                    <SelectItem hideIndicator key={boost} value={boost}>
                      {t(`settings:dictationVocabularyBoost_${boost}`)}
                    </SelectItem>
                  ))}
                </SettingsSelectControl>
              }
            />
          )}
          <SettingsRow
            id="setting-dictation-engine-path"
            title="settings:dictationEnginePath"
            description="settings:dictationEnginePathDescription"
            resetAction={
              voice.enginePath !== DEFAULT_VOICE.enginePath ? (
                <SettingResetButton
                  label={t("settings:dictationEnginePath")}
                  onClick={() => updateVoice({ enginePath: DEFAULT_VOICE.enginePath })}
                />
              ) : null
            }
            control={
              <DebouncedSettingTextInput
                size="sm"
                variant="soft"
                className="w-full sm:w-72"
                value={voice.enginePath}
                onCommit={(value) => updateVoice({ enginePath: value.trim() })}
                aria-label={t("settings:dictationEnginePath")}
                placeholder={t("settings:dictationEnginePathPlaceholder")}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
              />
            }
          />
        </>
      )}
    </SettingsSection>
  );
}
