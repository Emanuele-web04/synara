// FILE: mascotImages.ts
// Purpose: The baked mascot bodies (scripts/generate-mates-mascots.ts) by shape, tone and size,
//          shared by the live mascot and the mate notification icon.
// Layer: SynMate kit
// Exports: mascotImageUrl

import type { MateMascotShape } from "@synara/contracts";

const images = import.meta.glob<string>("./mascots/*.webp", {
  eager: true,
  query: "?no-inline",
  import: "default",
});

/** The baked body for `shape` in `tone` ("ink"/"paper" for SynMate), sharp at `px` css pixels. */
export function mascotImageUrl(
  shape: MateMascotShape,
  tone: string,
  px: number,
): string | undefined {
  const master = px <= 48 ? 96 : 256;
  return images[`./mascots/${shape}-${tone}-${master}.webp`];
}
