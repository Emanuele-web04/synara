// FILE: terminalRuntimeAppearance.browser.ts
// Purpose: Verifies terminal theme colors resolve from live browser CSS variables.
// Layer: Browser rendering tests for terminal runtime appearance

import { afterEach, describe, expect, it } from "vitest";

import {
  getTerminalMinimumContrastRatio,
  isTerminalBackgroundTranslucent,
  terminalThemeFromApp,
} from "./terminalRuntimeAppearance";

const root = document.documentElement;
const originalRootClassName = root.className;
const originalRootStyle = root.getAttribute("style");

afterEach(() => {
  root.className = originalRootClassName;
  if (originalRootStyle === null) {
    root.removeAttribute("style");
  } else {
    root.setAttribute("style", originalRootStyle);
  }
});

describe("terminalThemeFromApp", () => {
  it("uses Codex-style terminal tokens from the active theme pack", () => {
    root.classList.add("dark");
    root.style.setProperty("--color-token-terminal-background", "#0f0f11");
    root.style.setProperty("--color-token-terminal-foreground", "#e3e4e6");
    root.style.setProperty("--color-token-terminal-ansi-blue", "#606acc");
    root.style.setProperty("--color-token-terminal-ansi-green", "#56a554");
    root.style.setProperty("--color-token-terminal-ansi-magenta", "#c2a1ff");
    root.style.setProperty("--color-token-terminal-ansi-red", "#ff7e78");
    root.style.setProperty("--color-token-terminal-ansi-yellow", "#f5b44a");
    root.style.setProperty("--color-text-accent", "#8f96db");
    root.style.setProperty("--color-token-scrollbar-slider-background", "rgba(255,255,255,0.1)");
    root.style.setProperty(
      "--color-token-scrollbar-slider-hover-background",
      "rgba(255,255,255,0.2)",
    );
    root.style.setProperty(
      "--color-token-scrollbar-slider-active-background",
      "rgba(255,255,255,0.3)",
    );

    const theme = terminalThemeFromApp();

    expect(theme.background).toBe("rgb(15, 15, 17)");
    expect(theme.foreground).toBe("rgb(227, 228, 230)");
    expect(theme.cursor).toBe("rgb(227, 228, 230)");
    expect(theme.blue).toBe("rgb(96, 106, 204)");
    expect(theme.green).toBe("rgb(86, 165, 84)");
    expect(theme.magenta).toBe("rgb(194, 161, 255)");
    expect(theme.red).toBe("rgb(255, 126, 120)");
    expect(theme.yellow).toBe("rgb(245, 180, 74)");
    expect(theme.selectionBackground).toMatch(/^rgba\(\d+, \d+, \d+, 0\.\d+\)$/);
  });

  it("clears the background, and flags it for transparency, on a glass window", () => {
    root.style.setProperty("--color-token-terminal-background", "#0f0f11");
    expect(isTerminalBackgroundTranslucent(terminalThemeFromApp())).toBe(false);

    root.style.setProperty("--app-terminal-surface", "transparent");
    const theme = terminalThemeFromApp();

    // The theme's own RGB survives: xterm paints reverse-video text in its opaque form.
    expect(theme.background).toBe("rgba(15, 15, 17, 0)");
    expect(isTerminalBackgroundTranslucent(theme)).toBe(true);
  });

  it("re-resolves terminal palette and derived colors when theme variables change", () => {
    root.classList.add("dark");
    root.style.setProperty("--color-token-terminal-ansi-cyan", "#111111");
    root.style.setProperty("--color-text-accent", "#112233");

    expect(terminalThemeFromApp().cyan).toBe("rgb(17, 17, 17)");
    const firstSelection = terminalThemeFromApp().selectionBackground;

    root.style.setProperty("--color-token-terminal-ansi-cyan", "#222222");
    expect(terminalThemeFromApp().cyan).toBe("rgb(34, 34, 34)");

    root.style.setProperty("--color-text-accent", "#445566");
    const nextSelection = terminalThemeFromApp().selectionBackground;
    expect(nextSelection).not.toBe(firstSelection);
    expect(nextSelection).toMatch(/^rgba\(\d+, \d+, \d+, 0\.\d+\)$/);
  });
});

describe("getTerminalMinimumContrastRatio", () => {
  it("raises text contrast only on a light terminal", () => {
    root.classList.remove("dark");
    expect(getTerminalMinimumContrastRatio()).toBe(4.5);

    root.classList.add("dark");
    expect(getTerminalMinimumContrastRatio()).toBe(1);
  });
});
