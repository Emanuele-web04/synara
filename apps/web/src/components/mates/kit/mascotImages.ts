import type { MateMascotShape } from "@synara/contracts";

const images = import.meta.glob<string>("./mascots/*.webp", {
  eager: true,
  query: "?no-inline",
  import: "default",
});

export function mascotImageUrl(
  shape: MateMascotShape,
  tone: string,
  px: number,
): string | undefined {
  const master = px <= 48 ? 96 : 256;
  return images[`./mascots/${shape}-${tone}-${master}.webp`];
}
