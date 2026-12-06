// FILE: liquidGlass.contrast.test.ts
// Purpose: Guards the liquid-glass material's accessibility contract. The glass fill
//          opacities live in CSS; this test reads the stylesheet itself so lowering a fill
//          (or deleting an a11y fallback) fails here instead of shipping unreadable chrome.
// Layer: Web visual tokens — guardrail
// Exports: none

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./liquidGlass.css", import.meta.url), "utf8");

/** Reads the first declaration of a custom property from the top-level `:root` block. */
function rootToken(name: string): string {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(css);
  if (!match) throw new Error(`--${name} is not declared in liquidGlass.css`);
  return match[1]!.trim();
}

function percentageToken(name: string): number {
  const value = rootToken(name);
  const match = /^(\d+(?:\.\d+)?)%$/.exec(value);
  if (!match) throw new Error(`--${name} is not a percentage: ${value}`);
  return Number(match[1]) / 100;
}

type Rgb = readonly [number, number, number];

function channelLuminance(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The glass pane rgba(fill × alpha) over an arbitrary backdrop. */
function composite(fill: Rgb, backdrop: Rgb, alpha: number): Rgb {
  const mix = (f: number, b: number) => Math.round(alpha * f + (1 - alpha) * b);
  return [mix(fill[0], backdrop[0]), mix(fill[1], backdrop[1]), mix(fill[2], backdrop[2])];
}

// Base theme surfaces (index.css :root / .dark fallbacks, overridden per theme pack — the
// ratios below hold for the darkest/lightest stock pack and every pack within that range).
const THEMES = {
  light: {
    popover: [255, 255, 255] as Rgb,
    page: [252, 252, 252] as Rgb,
    card: [255, 255, 255] as Rgb,
    codeSurface: [247, 247, 247] as Rgb,
    inkPrimary: [38, 38, 38] as Rgb,
    inkMuted: [103, 103, 103] as Rgb,
    extremeContent: [0, 0, 0] as Rgb,
  },
  dark: {
    popover: [17, 17, 17] as Rgb,
    page: [14, 14, 14] as Rgb,
    card: [24, 24, 24] as Rgb,
    codeSurface: [26, 26, 26] as Rgb,
    inkPrimary: [245, 245, 245] as Rgb,
    inkMuted: [129, 129, 129] as Rgb,
    extremeContent: [255, 255, 255] as Rgb,
  },
} as const;

const AA_NORMAL = 4.5;

describe("liquid glass material", () => {
  it("declares a fill dense enough that primary ink keeps AA over any backdrop", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      for (const token of ["lg-fill-opacity", "lg-fill-opacity-overlay", "lg-fill-opacity-panel"]) {
        const alpha = percentageToken(token);
        const pane = composite(theme.popover, theme.extremeContent, alpha);
        expect(
          contrastRatio(theme.inkPrimary, pane),
          `${name} ${token}: primary ink over the harshest possible backdrop`,
        ).toBeGreaterThanOrEqual(AA_NORMAL);
      }
    }
  });

  it("keeps secondary ink at AA over every app surface the glass floats on", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      for (const token of ["lg-fill-opacity", "lg-fill-opacity-overlay", "lg-fill-opacity-panel"]) {
        const alpha = percentageToken(token);
        for (const backdrop of ["page", "card", "codeSurface"] as const) {
          const pane = composite(theme.popover, theme[backdrop], alpha);
          expect(
            contrastRatio(theme.inkMuted, pane),
            `${name} ${token} over ${backdrop}: secondary ink`,
          ).toBeGreaterThanOrEqual(AA_NORMAL);
        }
      }
    }
  });

  it("never drifts below the 85% opacity floor the contrast math depends on", () => {
    for (const token of ["lg-fill-opacity", "lg-fill-opacity-overlay", "lg-fill-opacity-panel"]) {
      expect(percentageToken(token), token).toBeGreaterThanOrEqual(0.85);
    }
  });

  it("honours prefers-reduced-transparency by going opaque with no blur", () => {
    const block = /@media \(prefers-reduced-transparency: reduce\) \{([\s\S]*?)\n\}/.exec(css);
    expect(block, "reduced-transparency block").not.toBeNull();
    const body = block![1]!;
    for (const token of ["lg-fill-opacity", "lg-fill-opacity-overlay", "lg-fill-opacity-panel"]) {
      expect(body, token).toContain(`--${token}: 100%`);
    }
    expect(body).toContain("--lg-blur-overlay: 0px");
    expect(body).toMatch(/backdrop-filter:\s*none !important/);
  });

  it("falls back to an opaque fill where backdrop-filter is unsupported", () => {
    const block =
      /@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\) \{([\s\S]*?)\n\}/.exec(
        css,
      );
    expect(block, "backdrop-filter fallback block").not.toBeNull();
    expect(block![1]).toContain("--lg-fill-opacity-overlay: 98%");
    expect(block![1]).toContain("--composer-glass-filter: none");
  });

  it("drops glass transitions under prefers-reduced-motion", () => {
    const block = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css);
    expect(block, "reduced-motion block").not.toBeNull();
    expect(block![1]).toContain("transition: none !important");
  });
});
