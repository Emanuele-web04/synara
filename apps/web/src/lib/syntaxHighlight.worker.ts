import {
  createHighlighterCore,
  type LanguageRegistration,
  type ThemeRegistration,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { DiffThemeName } from "./diffTheme";

export interface SyntaxHighlightRequest {
  readonly code: string;
  readonly language: string;
  readonly themeName: DiffThemeName;
  readonly languages: LanguageRegistration[];
  readonly themes: ThemeRegistration[];
}

const highlighter = createHighlighterCore({
  engine: createJavaScriptRegexEngine(),
  langs: [],
  themes: [],
});

self.onmessage = async ({ data }: MessageEvent<SyntaxHighlightRequest>) => {
  try {
    const engine = await highlighter;
    engine.loadLanguageSync(...data.languages);
    engine.loadThemeSync(...data.themes);
    const lang =
      engine.getLoadedLanguages().includes(data.language) || data.language === "ansi"
        ? data.language
        : "text";
    self.postMessage(engine.codeToHtml(data.code, { lang, theme: data.themeName }));
  } catch {
    self.postMessage(null);
  }
};
