import type { UiLocale } from "@synara/contracts/uiLocale";

import { currentTranslations } from "./translationSource";
import translatedFrom from "./locales/translated-source.json";
import de from "./locales/de/desktop.json";
import en from "./locales/en/desktop.json";
import es from "./locales/es/desktop.json";
import es419 from "./locales/es-419/desktop.json";
import fr from "./locales/fr/desktop.json";
import it from "./locales/it/desktop.json";
import ja from "./locales/ja/desktop.json";
import ko from "./locales/ko/desktop.json";
import pl from "./locales/pl/desktop.json";
import ptBR from "./locales/pt-BR/desktop.json";
import ru from "./locales/ru/desktop.json";
import sv from "./locales/sv/desktop.json";
import th from "./locales/th/desktop.json";
import tr from "./locales/tr/desktop.json";
import uk from "./locales/uk/desktop.json";
import zhCN from "./locales/zh-CN/desktop.json";
import zhTW from "./locales/zh-TW/desktop.json";

const catalogs = {
  en: { desktop: en },
  it: { desktop: it },
  pl: { desktop: pl },
  es: { desktop: es },
  fr: { desktop: fr },
  de: { desktop: de },
  "pt-BR": { desktop: ptBR },
  ja: { desktop: ja },
  ru: { desktop: ru },
  "zh-CN": { desktop: zhCN },
  "zh-TW": { desktop: zhTW },
  ko: { desktop: ko },
  tr: { desktop: tr },
  "es-419": { desktop: es419 },
  uk: { desktop: uk },
  th: { desktop: th },
  sv: { desktop: sv },
} satisfies Record<UiLocale, { desktop: Record<string, string> }>;

export const nativeLocalizationResources = Object.fromEntries(
  Object.entries(catalogs).map(([locale, catalog]) => [
    locale,
    locale === "en"
      ? catalog
      : {
          desktop: currentTranslations(catalogs.en, locale, catalog, translatedFrom).desktop ?? {},
        },
  ]),
) as Record<UiLocale, { desktop: Record<string, string> }>;
