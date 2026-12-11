// FILE: surfaceStyles.ts
// Purpose: Shared surface tokens for chrome that sits on the app background — the faint
//          filled material and the elevated hover treatment used by rows, chips, and menus.
// Layer: UI styling
// Exports: SOFT_SURFACE_FILL_CLASS_NAME, ELEVATED_HOVER_SURFACE_CLASS_NAME,
//          ELEVATED_HOVER_SURFACE_RAISED_TEXT_CLASS_NAME, MUTED_LABEL_TEXT_CLASS_NAME,
//          MUTED_LABEL_TEXT_COLOR, GLASS_RAISED_SURFACE_CLASS_NAME,
//          FLOATING_OVERLAY_SURFACE_CLASS_NAME

/**
 * Faint filled surface — the fill behind `soft` inputs (search fields) and the
 * grouped settings cards. Kept in one place so a filled box and a filled input
 * placed next to each other always read as the same material.
 *
 * It is a translucent overlay, so the rendered color follows whatever sits beneath
 * it (sidebar surface vs. settings surface); the material matches, not the pixel.
 */
export const SOFT_SURFACE_FILL_CLASS_NAME = "bg-foreground/2";

/**
 * Hover treatment for anything that raises off its surface on pointer-over: menu
 * items, picker triggers, row affordances, icon buttons, chips. One policy so every
 * hoverable surface in the app lights up with the same color and timing.
 */
export const ELEVATED_HOVER_SURFACE_CLASS_NAME =
  "transition-colors hover:bg-[var(--color-background-elevated-secondary)]";

/**
 * {@link ELEVATED_HOVER_SURFACE_CLASS_NAME} plus the text raise, for controls that rest
 * in a muted tone and come up to full foreground on hover (drag handles, link chips,
 * toolbar icon buttons).
 */
export const ELEVATED_HOVER_SURFACE_RAISED_TEXT_CLASS_NAME = `${ELEVATED_HOVER_SURFACE_CLASS_NAME} hover:text-foreground`;

/**
 * The app's muted label tone — chrome rather than content: transcript tool-call / file
 * rows, the "Worked for" and "Thinking" headers, composer picker labels, the composer
 * placeholder.
 *
 * Uses the tertiary ink (`--color-text-foreground-tertiary`, ~0.33 alpha at the default
 * contrast), the same level Codex uses for these labels. At that alpha the theme surface
 * dominates the mix, so the gray takes on each theme's tint instead of reading as the
 * same neutral gray everywhere. Do not stack an opacity modifier on top: the token is
 * already translucent.
 */
export const MUTED_LABEL_TEXT_CLASS_NAME = "text-[var(--color-text-foreground-tertiary)]";

/**
 * {@link MUTED_LABEL_TEXT_CLASS_NAME} as a raw CSS color, for the few call sites that
 * must pass a `color` through an inline style (e.g. markdown previews rendered inside
 * a tool row) instead of a class.
 */
export const MUTED_LABEL_TEXT_COLOR = "var(--color-text-foreground-tertiary)";

/**
 * Opts a surface that paints an opaque fill of its own (a card, a filled control) into the
 * raised glass tint on a whole-window glass shell, so it does not read as a solid block on a
 * translucent window. Inert everywhere else; the rule lives in index.css.
 */
export const GLASS_RAISED_SURFACE_CLASS_NAME = "app-glass-raised";

/**
 * Marks a floating overlay (menu, picker, popover, tooltip, toast). It takes the shared
 * overlay fill from index.css, and on a translucent window the page is cut out from under it
 * (see lib/glassOverlayCutout.ts), which finds overlays by this class.
 */
export const FLOATING_OVERLAY_SURFACE_CLASS_NAME = "app-popup-surface";
