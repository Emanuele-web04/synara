// Tailwind only emits an arbitrary-variant utility when the full token (e.g. `[&_p]:my-1.5`)
// appears as a literal in source, so each density spells out its values instead of building
// them from interpolated parts — a value-parameterized helper would silently drop the CSS.

export const COMPACT_CHAT_MARKDOWN_COZY_CLASS_NAME = [
  "[&_p]:my-1.5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0",
  "[&_ul]:my-1.5 [&_ol]:my-1.5",
  "[&_li]:my-0.5",
  "[&_pre]:my-2",
].join(" ");

export const COMPACT_CHAT_MARKDOWN_TIGHT_CLASS_NAME = [
  "[&_p]:my-0 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0",
  "[&_ul]:my-1 [&_ol]:my-1",
  "[&_li]:my-0.5",
  "[&_pre]:my-1.5",
].join(" ");
