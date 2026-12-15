// Display choices and the system-wide shortcut stay on this installation.
import { KeybindingShortcut } from "@synara/contracts";
import { Schema } from "effect";
import { useLocalStorage } from "./useLocalStorage";

const Preferences = Schema.Struct({
  showWords: Schema.Boolean,
  shortcut: KeybindingShortcut,
});
const defaults: typeof Preferences.Type = {
  showWords: true,
  shortcut: {
    ctrlKey: true,
    altKey: true,
    metaKey: false,
    shiftKey: false,
    modKey: false,
    key: "d",
  },
};
export function useDictationPreferences() {
  return useLocalStorage("synara:dictation-preferences:v1", defaults, Preferences);
}
