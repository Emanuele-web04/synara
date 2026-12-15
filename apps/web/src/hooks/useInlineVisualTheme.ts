import { INLINE_VISUAL_SERIES_COLORS, type InlineVisualTheme } from "@synara/shared/inlineVisual";
import { useLayoutEffect, useState } from "react";

import { useAppSettings } from "../appSettings";
import { getAppTypographyScale } from "../lib/appTypography";
import { useTheme } from "./useTheme";

const SHARED_THEME_VARIABLES = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--destructive-foreground",
  "--border",
  "--input",
  "--ring",
  "--info",
  "--info-foreground",
  "--success",
  "--success-foreground",
  "--warning",
  "--warning-foreground",
  "--radius",
] as const;

function readInlineVisualTheme(
  appearance: InlineVisualTheme["appearance"],
  chatFontSizePx: number,
): InlineVisualTheme {
  const variables: Record<string, string> = {};
  const computed =
    typeof document === "undefined" ? null : getComputedStyle(document.documentElement);
  if (computed) {
    for (const name of SHARED_THEME_VARIABLES) {
      const value = computed.getPropertyValue(name).trim();
      if (value) variables[name] = value;
    }
    const sans = computed.getPropertyValue("--font-ui-family").trim();
    const mono = computed.getPropertyValue("--font-mono-family").trim();
    if (sans) variables["--font-sans"] = sans;
    if (mono) variables["--font-mono"] = mono;
  }
  // Read from the setting: the root size variables are applied in an effect that may not have run yet.
  variables["--font-size"] = `${getAppTypographyScale(chatFontSizePx).chatPx}px`;
  INLINE_VISUAL_SERIES_COLORS[appearance].forEach((color, index) => {
    variables[`--series-${index + 2}`] = color;
  });
  return { appearance, variables };
}

function sameTheme(left: InlineVisualTheme, right: InlineVisualTheme): boolean {
  if (left.appearance !== right.appearance) return false;
  const leftNames = Object.keys(left.variables);
  return (
    leftNames.length === Object.keys(right.variables).length &&
    leftNames.every((name) => left.variables[name] === right.variables[name])
  );
}

export function useInlineVisualTheme(): InlineVisualTheme {
  const { resolvedTheme, activeTheme } = useTheme();
  const { settings } = useAppSettings();
  const chatFontSizePx = settings.chatFontSizePx;
  const [theme, setTheme] = useState(() => readInlineVisualTheme(resolvedTheme, chatFontSizePx));
  // activeTheme is a dependency on purpose: editing a custom theme changes root variables without changing light/dark.
  useLayoutEffect(() => {
    const next = readInlineVisualTheme(resolvedTheme, chatFontSizePx);
    setTheme((previous) => (sameTheme(previous, next) ? previous : next));
  }, [activeTheme, resolvedTheme, chatFontSizePx]);
  return theme;
}
