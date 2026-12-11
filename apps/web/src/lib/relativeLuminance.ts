// FILE: relativeLuminance.ts
// Purpose: The WCAG relative luminance of a `#rrggbb` color, for choosing a readable ink on it or
//          telling a near-black mark from one that shows on a dark surface.
// Layer: Web color helper (pure)
// Exports: relativeLuminance

function channel(value: number): number {
  const scaled = value / 255;
  return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
}

/** 0 (black) to 1 (white) for `hex` (`#rrggbb`, the `#` optional); null for anything else. */
export function relativeLuminance(hex: string): number | null {
  const match = /^#?([0-9a-f]{6})$/iu.exec(hex.trim());
  if (!match?.[1]) return null;
  const value = Number.parseInt(match[1], 16);
  return (
    0.2126 * channel((value >> 16) & 0xff) +
    0.7152 * channel((value >> 8) & 0xff) +
    0.0722 * channel(value & 0xff)
  );
}
