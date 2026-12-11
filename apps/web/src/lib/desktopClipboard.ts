// FILE: desktopClipboard.ts
// Purpose: Tiny renderer-side wrapper for desktop clipboard image writes exposed by
// Electron preload. Browser-only clipboard fallbacks live with the calling feature.
// Layer: Web desktop bridge utility
// Exports: hasDesktopPngClipboard, copyPngBlobToDesktopClipboard

const desktopPngWriter = () =>
  typeof window === "undefined" ? undefined : window.desktopBridge?.clipboard?.writeImagePngDataUrl;

/** Whether the desktop app can write PNGs itself, without the page's focus or a user gesture. */
export const hasDesktopPngClipboard = () => desktopPngWriter() !== undefined;

export async function copyPngBlobToDesktopClipboard(blob: Blob): Promise<boolean> {
  const writeImagePngDataUrl = desktopPngWriter();
  if (!writeImagePngDataUrl) {
    return false;
  }

  const dataUrl = await blobToDataUrl(blob);
  if (!dataUrl?.startsWith("data:image/png;base64,")) {
    return false;
  }

  try {
    return await writeImagePngDataUrl(dataUrl);
  } catch {
    return false;
  }
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
  if (typeof FileReader === "undefined") {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.addEventListener("error", () => resolve(null));
    reader.addEventListener("load", () =>
      resolve(typeof reader.result === "string" ? reader.result : null),
    );
    reader.readAsDataURL(blob);
  });
}
