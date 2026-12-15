export const SOFT_SURFACE_FILL_CLASS_NAME = "bg-foreground/2";

export const ELEVATED_HOVER_SURFACE_CLASS_NAME =
  "transition-colors hover:bg-[var(--color-background-elevated-secondary)]";

export const ELEVATED_HOVER_SURFACE_RAISED_TEXT_CLASS_NAME = `${ELEVATED_HOVER_SURFACE_CLASS_NAME} hover:text-foreground`;

/** Do not stack an opacity modifier: the tertiary token is already translucent, so the theme surface tints the gray. */
export const MUTED_LABEL_TEXT_CLASS_NAME = "text-[var(--color-text-foreground-tertiary)]";

export const MUTED_LABEL_TEXT_COLOR = "var(--color-text-foreground-tertiary)";

export const GLASS_RAISED_SURFACE_CLASS_NAME = "app-glass-raised";

export const FLOATING_OVERLAY_SURFACE_CLASS_NAME = "app-popup-surface";
