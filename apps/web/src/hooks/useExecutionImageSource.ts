import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@synara/contracts";
import { type SyntheticEvent, useEffect, useState } from "react";

import { recallImageSize, rememberImageSize, type ImageSize } from "~/lib/imageSizeMemory";
import { fetchExecutionImageResourceUrl, isDesktopFrameResourceUrl } from "~/lib/wsHttpUrl";

function isCurrentImageEvent(
  event: SyntheticEvent<HTMLImageElement>,
  source: string | undefined,
): boolean {
  return (
    typeof source === "string" &&
    source.length > 0 &&
    event.currentTarget.getAttribute("src") === source
  );
}

/** Preview endpoints can stream workspace files, so bound bytes before making a blob URL. */
export async function readExecutionImageBlob(
  response: Response,
  signal: AbortSignal,
): Promise<Blob> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Could not load image preview.");
  }
  const mimeType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!mimeType?.startsWith("image/")) {
    await response.body?.cancel();
    throw new Error("This resource is not an image preview.");
  }
  const declaredSize = response.headers.get("Content-Length");
  if (declaredSize && Number(declaredSize) > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
    await response.body?.cancel();
    throw new Error("Image preview exceeds the permitted size.");
  }
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const reader = response.body?.getReader();
  let size = 0;
  let completed = false;
  if (reader) {
    try {
      while (true) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) {
          completed = true;
          break;
        }
        size += value.byteLength;
        if (size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
          await reader.cancel();
          throw new Error("Image preview exceeds the permitted size.");
        }
        chunks.push(new Uint8Array(value));
      }
    } finally {
      if (!completed) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  signal.throwIfAborted();
  return new Blob(chunks, { type: mimeType });
}

export function useExecutionImageSource(
  source: string | undefined,
  lazy = true,
  layoutIdentity = source,
) {
  const proxied = isDesktopFrameResourceUrl(source);
  const [element, setElement] = useState<HTMLImageElement | null>(null);
  const [visibility, setVisibility] = useState({ source, visible: false, visit: 0 });
  const [measured, setMeasured] = useState<{
    layoutIdentity: string | undefined;
    size: ImageSize | null;
  }>(() => ({ layoutIdentity, size: recallImageSize(layoutIdentity) }));
  if (measured.layoutIdentity !== layoutIdentity)
    setMeasured({ layoutIdentity, size: recallImageSize(layoutIdentity) });
  const [loaded, setLoaded] = useState<{
    source: string | undefined;
    visit: number;
    url?: string;
    error?: boolean;
  }>(() => ({ source, visit: 0 }));
  if (loaded.source !== source) setLoaded({ source, visit: 0 });
  const visible = !lazy || (visibility.source === source && visibility.visible);
  const visit = lazy ? visibility.visit : 0;

  useEffect(() => {
    if (!proxied || !source || !lazy || !element) return;
    const updateVisibility = (visible: boolean) =>
      setVisibility((current) =>
        current.source === source && current.visible === visible
          ? current
          : { source, visible, visit: current.visit + (visible ? 1 : 0) },
      );
    if (typeof IntersectionObserver === "undefined") {
      updateVisibility(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        updateVisibility(entries.some((entry) => entry.isIntersecting));
      },
      { rootMargin: "200px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, lazy, proxied, source]);

  useEffect(() => {
    if (!proxied || !source || !visible) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void fetchExecutionImageResourceUrl(source, { signal: controller.signal })
      .then((response) => readExecutionImageBlob(response, controller.signal))
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setLoaded({ source, visit, url: objectUrl });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLoaded({ source, visit, error: true });
          controller.abort();
        }
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [proxied, source, visible, visit]);

  const current = loaded.source === source && loaded.visit === visit ? loaded : null;
  const eventSource = proxied ? (visible ? current?.url : undefined) : source;
  const knownSize = measured.layoutIdentity === layoutIdentity ? measured.size : null;
  const intrinsicSize = proxied ? knownSize : null;
  // An img without src loses its intrinsic ratio in Chromium; an empty vector keeps layout stable without retaining decoded bytes.
  const placeholder = intrinsicSize
    ? `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${intrinsicSize.width}" height="${intrinsicSize.height}"/>`)}`
    : undefined;
  return {
    ref: proxied ? setElement : undefined,
    src: proxied ? ((visible ? current?.url : undefined) ?? placeholder) : source,
    error: proxied && current?.error === true,
    knownSize,
    intrinsicProps: intrinsicSize
      ? {
          width: intrinsicSize.width,
          height: intrinsicSize.height,
          style: {
            height: "auto",
            aspectRatio: `${intrinsicSize.width} / ${intrinsicSize.height}`,
          },
        }
      : {},
    onLoad: (event: SyntheticEvent<HTMLImageElement>) => {
      if (!isCurrentImageEvent(event, eventSource)) return false;
      const size = rememberImageSize(layoutIdentity, event.currentTarget);
      if (proxied && size)
        setMeasured((previous) =>
          previous.layoutIdentity === layoutIdentity &&
          previous.size?.width === size.width &&
          previous.size.height === size.height
            ? previous
            : { layoutIdentity, size },
        );
      return true;
    },
    onError: (event: SyntheticEvent<HTMLImageElement>) => isCurrentImageEvent(event, eventSource),
  };
}
