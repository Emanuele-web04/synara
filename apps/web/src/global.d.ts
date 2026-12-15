declare module "@fontsource-variable/jetbrains-mono";

// The engine ships language definitions without declarations; only the language configuration is consumed.
declare module "monaco-editor/languages/definitions/*" {
  export const conf: import("monaco-editor/editor/editor.api").languages.LanguageConfiguration;
}
