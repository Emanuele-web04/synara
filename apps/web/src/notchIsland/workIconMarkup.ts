// FILE: workIconMarkup.ts
// Purpose: Turn the glyph the chat draws beside a line of work into SVG the notch island can render.
// Layer: Web runtime helper
// Exports: resolveIconMarkup, workIconMarkup, subscribeWorkIcons, workIconLookup

import { createElement, type ComponentType } from "react";

import { renderStaticMarkup } from "../lib/renderStaticMarkup";
import type { NotchIslandChatIcon } from "./buildNotchIslandChat";

/** The island tints these itself, so the ink only has to be opaque. */
const ISLAND_WORK_ICON_INK = "#8A8A8A";
const ICON_PIXELS = 32;

export type ResolvedIconMarkup =
  | { readonly kind: "svg"; readonly svg: string }
  /** A glyph the app paints as a CSS mask over this image file. */
  | { readonly kind: "mask"; readonly url: string };

function inked(svg: string): string {
  return svg.replaceAll("currentColor", ISLAND_WORK_ICON_INK);
}

/**
 * The app's glyphs come in three shapes: an `<svg>` with pixel sizes, an `<svg>` sized in
 * `em` (which has no size outside a page), and a `<span>` masked with an SVG file.
 */
export function resolveIconMarkup(markup: string): ResolvedIconMarkup | null {
  const trimmed = markup.trimStart();
  if (trimmed.startsWith("<svg")) {
    const end = trimmed.indexOf(">");
    if (end < 0) return null;
    const root = trimmed
      .slice(0, end)
      .replace(
        /\s(width|height)="[^"]*em"/g,
        (_match, name: string) => ` ${name}="${ICON_PIXELS}"`,
      );
    return { kind: "svg", svg: inked(root + trimmed.slice(end)) };
  }
  const mask = /mask:url\((?:&quot;|")?([^)"&]+\.svg)(?:&quot;|")?\)/.exec(trimmed);
  return mask?.[1] ? { kind: "mask", url: mask[1] } : null;
}

type IconComponent = ComponentType<{
  width?: number | string;
  height?: number | string;
  "aria-hidden"?: boolean;
}>;

const icons = new Map<unknown, NotchIslandChatIcon | null>();
const listeners = new Set<() => void>();
let lookup: typeof workIconMarkup = workIconMarkup;
let nextKey = 0;

export function subscribeWorkIcons(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** workIconMarkup under a new identity each time a glyph that had to be loaded becomes available. */
export function workIconLookup(): typeof workIconMarkup {
  return lookup;
}

/**
 * The glyph as SVG markup under a key that stays the same while the page lives. A masked
 * glyph is loaded once in the background: the line has no glyph until then.
 */
export function workIconMarkup(Icon: unknown): NotchIslandChatIcon | null {
  const cached = icons.get(Icon);
  if (cached !== undefined) return cached;
  const key = `work-${nextKey}`;
  nextKey += 1;
  const resolved = resolveIconMarkup(
    renderStaticMarkup(
      createElement(Icon as IconComponent, {
        width: ICON_PIXELS,
        height: ICON_PIXELS,
        "aria-hidden": true,
      }),
    ),
  );
  if (resolved?.kind === "svg") {
    const icon = { key, svg: resolved.svg };
    icons.set(Icon, icon);
    return icon;
  }
  icons.set(Icon, null);
  if (resolved?.kind === "mask") {
    void fetch(resolved.url)
      .then((response) => (response.ok ? response.text() : null))
      .then((svg) => {
        if (!svg?.trimStart().startsWith("<svg")) return;
        icons.set(Icon, { key, svg: inked(svg.trim()) });
        lookup = (icon) => workIconMarkup(icon);
        for (const listener of listeners) listener();
      })
      // The line simply keeps no glyph.
      .catch(() => {});
  }
  return null;
}
