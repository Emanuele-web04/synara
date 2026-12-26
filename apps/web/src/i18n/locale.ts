import {
  normalizeLanguagePreference,
  resolveUiLocale,
  type UiLanguagePreference,
  type UiLocale,
} from "@synara/shared/uiLocale";

import { APP_SETTINGS_STORAGE_KEY } from "../appSettingsStorage";
import { readWorkspaceFrame } from "../lib/hosts/workspaceFrame";

export type UiCatalog = Readonly<Record<string, Readonly<Record<string, string>>>>;

// A glob keeps every catalog in its own lazy chunk and out of the type checker.
const catalogLoaders = import.meta.glob<UiCatalog>(
  "../../../../packages/shared/src/locales/*/web.json",
  { import: "default" },
);

/** English is bundled, so it has no catalog to load. */
export async function loadUiCatalog(locale: UiLocale): Promise<UiCatalog | null> {
  const load = catalogLoaders[`../../../../packages/shared/src/locales/${locale}/web.json`];
  return load ? await load() : null;
}

export function readLanguagePreference(
  storage: Pick<Storage, "getItem"> = localStorage,
): UiLanguagePreference {
  try {
    const settings: unknown = JSON.parse(storage.getItem(APP_SETTINGS_STORAGE_KEY) ?? "null");
    return typeof settings === "object" && settings !== null && "language" in settings
      ? normalizeLanguagePreference(settings.language)
      : "system";
  } catch {
    return "system";
  }
}

// Packaged Electron can pin navigator.languages to en-US, so the desktop reports the OS list itself.
function systemLanguages(): readonly string[] {
  const native =
    readWorkspaceFrame()?.controller.presentation?.readSystemLanguages?.() ??
    window.desktopBridge?.getSystemLanguages?.() ??
    [];
  return native.length > 0 ? native : navigator.languages;
}

export function resolvePreferredLocale(preference: UiLanguagePreference): UiLocale {
  return resolveUiLocale(preference, preference === "system" ? systemLanguages() : []);
}

/** Keeps the reader's regional formats unless they belong to another language than the interface. */
export function resolveFormatLocale(locale: string, systemLocale: string): string {
  return locale === "en" ||
    new Intl.Locale(systemLocale).language === new Intl.Locale(locale).language
    ? systemLocale
    : locale;
}
