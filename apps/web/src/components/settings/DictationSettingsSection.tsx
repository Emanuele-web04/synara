// FILE: DictationSettingsSection.tsx
// Purpose: Settings for built-in dictation: engine, model download, language, vocabulary.
// Layer: Settings view
// Exports: DictationSettingsSection

import { DEFAULT_SERVER_SETTINGS, VOICE_ENGINE_MODES, type VoiceSettings } from "@synara/contracts";
import {
  HEX_MODEL_CATALOG,
  languageDisplayName,
  findHexModel,
  recommendHexModel,
} from "@synara/hex-stt/modelCatalog";
import {
  VOCABULARY_BOOSTS,
  formatVocabularyText,
  parseVocabularyText,
} from "@synara/hex-stt/vocabulary";
import { useEffect, useState } from "react";

import { type AppSettingsBinding, useGlobalDictationEnabled } from "~/appSettings";
import { DebouncedSettingTextInput } from "~/components/settings/DebouncedSettingTextInput";
import { SettingResetButton, SettingsSelectControl } from "~/components/settings/SettingControls";
import { SettingsRow, SettingsSection } from "~/components/settings/SettingsPanelPrimitives";
import { isMacNavigatorPlatform } from "~/lib/utils";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import { Switch } from "~/components/ui/switch";
import { SelectItem } from "~/components/ui/select";
import { Button } from "~/components/ui/button";
import { useLocalVoiceDictation, localVoiceDownloadPercent } from "~/hooks/useLocalVoiceDictation";
import { useTranslation } from "~/i18n";

const LANGUAGE_CHOICES = [
  "",
  "en",
  "de",
  "fr",
  "es",
  "it",
  "pt",
  "nl",
  "pl",
  "sv",
  "da",
  "fi",
  "cs",
  "el",
  "hu",
  "ro",
  "ru",
  "uk",
  "tr",
  "zh",
  "yue",
  "vi",
  "ja",
  "ko",
  "ar",
  "hi",
  "he",
] as const;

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
  const [draft, setDraft] = useState(() => formatVocabularyText(voice.vocabulary));
  useEffect(() => {
    setDraft(formatVocabularyText(voice.vocabulary));
  }, [voice.vocabulary]);
  return (
    <textarea
      id="setting-dictation-vocabulary-input"
      className="min-h-24 w-full rounded-lg border border-border bg-background px-3 py-2 text-ui-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
      aria-label={t("settings:dictationVocabularyAria")}
      placeholder={t("settings:dictationVocabularyPlaceholder")}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => onSave(parseVocabularyText(draft))}
    />
  );
}

export function DictationSettingsSection({ settings, updateSettings }: AppSettingsBinding) {
  const { t } = useTranslation();
  const voice = { ...DEFAULT_VOICE, ...settings.voice };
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
  } = useLocalVoiceDictation(true);
  const percent = localVoiceDownloadPercent(status);
  const selectedModelId =
    voice.model.trim() ||
    status?.selected.model ||
    recommendHexModel(voice.language, status?.models).id;
  const selected = findHexModel(selectedModelId);
  const nanoSelected = selectedModelId === "cohere_transcribe_2_nano";
  const liveModel = status?.models.find((model) => model.id === selectedModelId);
  const installed = liveModel?.installed && liveModel.verified;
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
    if (status.download.state === "failed") {
      return t("settings:dictationDownloadFailed", { message: status.download.message });
    }
    if (status.download.state === "verifying") {
      return t("settings:dictationVerifying");
    }
    if (status.download.state === "loading") return t("chat:dictationSetupLoading");
    if (downloading && percent !== null) {
      return t("settings:dictationDownloading", { percent });
    }
    if (!status.verified) {
      // A helper from PATH or a custom build still works; say so rather than
      // implying the pinned, verified engine.
      return t("settings:dictationEngineUnverified", { version: status.version ?? "" });
    }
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

      {window.desktopBridge?.onGlobalDictationCommand &&
        !readWorkspaceFrame() &&
        isMacNavigatorPlatform() && (
          <SettingsRow
            id="setting-dictation-global"
            title="settings:dictationShortcut"
            description="settings:dictationShortcutDescription"
            control={
              <Switch
                aria-label={t("settings:dictationShortcut")}
                checked={globalDictation}
                disabled={
                  !globalDictation &&
                  (voice.engine !== "on-device" || !status?.available || !installed || busy)
                }
                onCheckedChange={setGlobalDictation}
              />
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

      <SettingsRow
        id="setting-dictation-model"
        title="settings:dictationModel"
        description={selected?.description ?? t("settings:dictationModelDescription")}
        status={
          <div className="flex flex-col gap-1">
            <span className={status?.available === false ? "text-muted-foreground" : undefined}>
              {statusText}
            </span>
            {percent !== null ? (
              <span className="h-1 w-40 overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full bg-primary transition-[width] duration-300"
                  style={{ width: `${percent}%` }}
                />
              </span>
            ) : null}
          </div>
        }
        control={
          <div className="flex items-center gap-2">
            <SettingsSelectControl
              value={selectedModelId}
              disabled={!status?.available || busy || isStartingDownload}
              onValueChange={(value) => {
                const next = HEX_MODEL_CATALOG.find((model) => model.id === value);
                if (next) {
                  const resetLanguage =
                    next.id === "cohere_transcribe_2_nano" &&
                    !next.languages.includes(voice.language);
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
                  {`${model.name} · ${formatBytes(model.downloadBytes)}`}
                </SelectItem>
              ))}
            </SettingsSelectControl>
            {!status && !isLoading ? (
              <Button size="sm" variant="ghost" onClick={refresh}>
                {t("common:common_retry")}
              </Button>
            ) : busy ? (
              <Button size="sm" variant="ghost" disabled={isCancelling} onClick={cancelDownload}>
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
        description="settings:dictationLanguageDescription"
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
            value={voice.language}
            onValueChange={(value) => updateVoice({ language: value })}
            ariaLabel={t("settings:dictationLanguage")}
            valueContent={
              voice.language
                ? languageDisplayName(voice.language)
                : t("settings:dictationLanguageAuto")
            }
          >
            {LANGUAGE_CHOICES.map((code) => (
              <SelectItem
                hideIndicator
                key={code || "auto"}
                value={code}
                disabled={Boolean(
                  voice.model && nanoSelected && code && !selected?.languages.includes(code),
                )}
              >
                {code ? languageDisplayName(code) : t("settings:dictationLanguageAuto")}
              </SelectItem>
            ))}
          </SettingsSelectControl>
        }
      />

      {!nanoSelected && (
        <>
          <SettingsRow
            id="setting-dictation-vocabulary"
            title="settings:dictationVocabulary"
            description="settings:dictationVocabularyDescription"
          >
            <VocabularyEditor
              voice={voice}
              onSave={(entries) => updateVoice({ vocabulary: [...entries] })}
            />
          </SettingsRow>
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
        </>
      )}
    </SettingsSection>
  );
}
