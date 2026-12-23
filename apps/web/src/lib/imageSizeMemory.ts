import { LRUCache } from "./lruCache";

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

const MAX_REMEMBERED_IMAGE_SIZES = 2_000;
const rememberedImageSizes = new LRUCache<ImageSize>(
  MAX_REMEMBERED_IMAGE_SIZES,
  MAX_REMEMBERED_IMAGE_SIZES,
);

/** The virtualized transcript remounts rows while scrolling; a known size gives an image its height before it loads. */
export function recallImageSize(key: string | undefined): ImageSize | null {
  return key ? rememberedImageSizes.get(key) : null;
}

export function rememberImageSize(
  key: string | undefined,
  image: Pick<HTMLImageElement, "naturalWidth" | "naturalHeight">,
): ImageSize | null {
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!(width > 0) || !(height > 0)) return null;
  const size = { width, height };
  // Inline bytes would be retained as the cache key.
  if (key && !/^(?:data|blob):/i.test(key)) rememberedImageSizes.set(key, size, 1);
  return size;
}

export function clearRememberedImageSizes(): void {
  rememberedImageSizes.clear();
}
