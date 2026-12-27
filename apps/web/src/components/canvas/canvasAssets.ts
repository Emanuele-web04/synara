import type { CanvasAsset } from "@synara/contracts";
import { useEffect, useMemo, useState } from "react";
import {
  acquireAssetUrl,
  acquireDesignFont,
  designFontFamily,
  designFontMap,
  releaseAssetUrl,
  releaseDesignFont,
  retainDesignFont,
  type DesignRenderContext,
  type LoadedCanvasAsset,
} from "~/lib/designCanvas";
import { registerIdleCacheReclaimer } from "~/lib/rendererIdleCacheRegistry";
import { ensureNativeApi } from "~/nativeApi";

const loaded = new Map<string, { data: Promise<string>; bytes: number }>();
const MAX_CACHED_BYTES = 64 * 1024 * 1024;

registerIdleCacheReclaimer(() => {
  loaded.clear();
});

function evict() {
  let total = 0;
  for (const entry of loaded.values()) total += entry.bytes;
  for (const [hash, entry] of loaded) {
    if (total <= MAX_CACHED_BYTES) break;
    loaded.delete(hash);
    total -= entry.bytes;
  }
}

export function loadCanvasAsset(workId: string, asset: CanvasAsset): Promise<LoadedCanvasAsset> {
  let entry = loaded.get(asset.sha256);
  if (entry) {
    loaded.delete(asset.sha256);
  } else {
    const data = ensureNativeApi()
      .canvas.getAsset({ workId, assetId: asset.id })
      .then((result) => {
        if (result.sha256 !== asset.sha256) throw new Error("Canvas asset changed.");
        return result.data;
      });
    entry = { data, bytes: asset.sizeBytes };
    const current = entry;
    data.catch(() => {
      if (loaded.get(asset.sha256) === current) loaded.delete(asset.sha256);
    });
  }
  loaded.set(asset.sha256, entry);
  evict();
  return entry.data.then((data) => ({ ...asset, data }));
}

export async function loadCanvasAssets(
  workId: string,
  assets: readonly CanvasAsset[] | undefined,
): Promise<LoadedCanvasAsset[]> {
  const settled = await Promise.allSettled(
    (assets ?? []).map((asset) => loadCanvasAsset(workId, asset)),
  );
  return settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
}

export function useCanvasAssetUrls(workId: string, assets: readonly CanvasAsset[] | undefined) {
  const images = useMemo(
    () => (assets ?? []).filter((asset) => asset.mimeType !== "font/woff2"),
    [assets],
  );
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    let active = true;
    const acquired: CanvasAsset[] = [];
    void loadCanvasAssets(workId, images).then((ready) => {
      if (!active) return;
      const next = new Map<string, string>();
      for (const asset of ready) {
        next.set(asset.id, acquireAssetUrl(asset));
        acquired.push(asset);
      }
      setUrls((current) =>
        current.size === next.size && [...next].every(([id, url]) => current.get(id) === url)
          ? current
          : next,
      );
    });
    return () => {
      active = false;
      acquired.forEach(releaseAssetUrl);
    };
  }, [images, workId]);
  return useMemo(() => (id: string) => urls.get(id) ?? null, [urls]);
}

export function useCanvasFonts(workId: string, assets: readonly CanvasAsset[] | undefined) {
  const fonts = useMemo(() => designFontMap(assets ?? []), [assets]);
  useEffect(() => {
    let active = true;
    const releases: (() => void)[] = [];
    for (const asset of assets ?? []) {
      if (asset.mimeType !== "font/woff2") continue;
      const family = fonts.get(designFontFamily(asset).toLowerCase())!;
      const release = () => releaseDesignFont(asset, family);
      if (retainDesignFont(asset, family)) releases.push(release);
      else
        void loadCanvasAsset(workId, asset).then(
          (loaded) => {
            if (active && acquireDesignFont(loaded, family)) releases.push(release);
          },
          () => {},
        );
    }
    return () => {
      active = false;
      releases.forEach((release) => release());
    };
  }, [assets, fonts, workId]);
  return fonts;
}

export function useCanvasPreviewContext(
  workId: string,
  assets: readonly CanvasAsset[] | undefined,
): DesignRenderContext {
  const fonts = useCanvasFonts(workId, assets);
  const assetUrl = useCanvasAssetUrls(workId, assets);
  return useMemo(() => ({ fonts, assetUrl }), [assetUrl, fonts]);
}
