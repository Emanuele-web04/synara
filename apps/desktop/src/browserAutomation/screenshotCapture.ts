import type {
  BrowserScreenshotHostOutput,
  BrowserScreenshotInput,
  BrowserTabId,
} from "@synara/contracts";

import type { BrowserAutomationVisibleRuntime } from "../browserManager";
import { drainOnAbort, sendCdpCommand, throwIfAborted } from "./cdpRuntime";
import { browserHostError } from "./hostErrors";

const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const MAX_SCREENSHOT_WIDTH = 3_840;
const MAX_FULL_PAGE_HEIGHT = 16_384;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

let screenshotTail: Promise<void> = Promise.resolve();

const withScreenshotLock = async <T>(operation: () => Promise<T>): Promise<T> => {
  const previous = screenshotTail;
  let release!: () => void;
  screenshotTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
};

function screenshotTooLarge(runtime: BrowserAutomationVisibleRuntime): never {
  return browserHostError({
    code: "BrowserScreenshotTooLarge",
    tabId: runtime.tabId as BrowserTabId,
  });
}

const pngDimensions = (
  runtime: BrowserAutomationVisibleRuntime,
  data: Buffer,
): { readonly width: number; readonly height: number } => {
  if (
    data.byteLength < 24 ||
    !data.subarray(0, PNG_SIGNATURE.byteLength).equals(PNG_SIGNATURE) ||
    data.subarray(12, 16).toString("ascii") !== "IHDR"
  ) {
    screenshotTooLarge(runtime);
  }
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (width < 1 || height < 1) {
    screenshotTooLarge(runtime);
  }
  return { width, height };
};

const boundedUrl = (value: string): string => {
  const buffer = Buffer.from(value, "utf8");
  if (buffer.byteLength <= 8_192) return value;
  let end = 8_192;
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString("utf8");
};

const captureViewport = async (
  runtime: BrowserAutomationVisibleRuntime,
  signal?: AbortSignal,
  rect?: Electron.Rectangle,
): Promise<{ readonly png: Buffer; readonly width: number; readonly height: number }> => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // Immediately after load/resize the compositor can reject a capture or
    // return an empty image before the first frame of the new surface arrives.
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 32));
    throwIfAborted(signal);
    let image;
    try {
      image = await drainOnAbort(runtime.webContents.capturePage(rect), signal);
    } catch {
      throwIfAborted(signal);
      if (runtime.webContents.isDestroyed()) {
        browserHostError({
          code: "BrowserRuntimeDisconnected",
          retryable: true,
          phase: "runtime",
          effectMayHaveCommitted: false,
        });
      }
      continue;
    }
    const initialSize = image.getSize();
    if (initialSize.width > MAX_SCREENSHOT_WIDTH || initialSize.height > MAX_FULL_PAGE_HEIGHT) {
      const scale = Math.min(
        MAX_SCREENSHOT_WIDTH / initialSize.width,
        MAX_FULL_PAGE_HEIGHT / initialSize.height,
      );
      image = image.resize({
        width: Math.max(1, Math.floor(initialSize.width * scale)),
        height: Math.max(1, Math.floor(initialSize.height * scale)),
        quality: "best",
      });
    }
    const png = image.toPNG();
    if (png.byteLength >= 24) {
      const dimensions = pngDimensions(runtime, png);
      if (
        png.byteLength > MAX_SCREENSHOT_BYTES ||
        dimensions.width > MAX_SCREENSHOT_WIDTH ||
        dimensions.height > MAX_FULL_PAGE_HEIGHT
      )
        screenshotTooLarge(runtime);
      return { png, ...dimensions };
    }
  }
  browserHostError({
    code: "BrowserMalformedResponse",
    tabId: runtime.tabId as BrowserTabId,
    retryable: true,
    phase: "snapshot",
    effectMayHaveCommitted: false,
  });
};

// A parked guest may not apply a pending zoom until Viz has a consumer.
// Request only one pixel, using the same serialized capture and drain as proof.
export const flushBrowserViewport = async (
  runtime: BrowserAutomationVisibleRuntime,
  signal: AbortSignal,
): Promise<void> => {
  await withScreenshotLock(() =>
    captureViewport(runtime, signal, { x: 0, y: 0, width: 1, height: 1 }),
  );
};

const base64DecodedByteLength = (base64: string): number => {
  const len = base64.length;
  if (len === 0) return 0;
  let padding = 0;
  if (base64.endsWith("==")) padding = 2;
  else if (base64.endsWith("=")) padding = 1;
  return Math.max(0, Math.floor((len * 3) / 4) - padding);
};

const captureFullPage = async (
  runtime: BrowserAutomationVisibleRuntime,
  signal?: AbortSignal,
): Promise<{
  readonly pngBase64: string;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
  readonly clipped: boolean;
}> => {
  const metrics = await sendCdpCommand<{
    readonly cssContentSize: { readonly width: number; readonly height: number };
  }>(runtime, "Page.getLayoutMetrics", {}, signal);
  const rawWidth = Math.max(1, Math.ceil(metrics.cssContentSize.width));
  const rawHeight = Math.max(1, Math.ceil(metrics.cssContentSize.height));
  const width = Math.min(MAX_SCREENSHOT_WIDTH, rawWidth);
  const height = Math.min(MAX_FULL_PAGE_HEIGHT, rawHeight);
  const clipped = width < rawWidth || height < rawHeight;
  const scales = [1, 0.75, 0.5, 0.25] as const;
  for (const scale of scales) {
    throwIfAborted(signal);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await sendCdpCommand<{ readonly data?: string }>(
        runtime,
        "Page.captureScreenshot",
        {
          format: "png",
          fromSurface: true,
          captureBeyondViewport: true,
          optimizeForSpeed: true,
          clip: { x: 0, y: 0, width, height, scale },
        },
        signal,
      );
      const rawBase64 = typeof response.data === "string" ? response.data : "";
      const byteLength = base64DecodedByteLength(rawBase64);
      if (byteLength < 24) continue;
      // Decode only the 24-byte PNG header instead of allocating an 8 MiB Buffer only to re-encode it.
      const header = Buffer.from(rawBase64.slice(0, 32), "base64");
      const dimensions = pngDimensions(runtime, header);
      if (dimensions.width > MAX_SCREENSHOT_WIDTH || dimensions.height > MAX_FULL_PAGE_HEIGHT)
        break;
      if (byteLength <= MAX_SCREENSHOT_BYTES) {
        return { pngBase64: rawBase64, byteLength, ...dimensions, clipped };
      }
      break;
    }
  }
  screenshotTooLarge(runtime);
};

export const captureBrowserScreenshot = async (
  runtime: BrowserAutomationVisibleRuntime,
  input: Pick<BrowserScreenshotInput, "fullPage">,
  signal?: AbortSignal,
): Promise<BrowserScreenshotHostOutput> =>
  withScreenshotLock(async () => {
    throwIfAborted(signal);
    let subscribed = false;
    const stopFrames = () => {
      if (!subscribed) return;
      subscribed = false;
      if (!runtime.webContents.isDestroyed()) runtime.webContents.endFrameSubscription();
    };
    // A hidden native view needs a Viz capture consumer across CDP's temporary
    // full-page resize; it keeps pixels flowing without revealing or focusing it.
    if (input.fullPage && runtime.webContents.getType() !== "webview") {
      runtime.webContents.beginFrameSubscription(true, () => {});
      subscribed = true;
      signal?.addEventListener("abort", stopFrames, { once: true });
    }
    let captured: {
      readonly pngBase64: string;
      readonly byteLength: number;
      readonly width: number;
      readonly height: number;
      readonly clipped: boolean;
    };
    try {
      throwIfAborted(signal);
      if (input.fullPage) {
        captured = await captureFullPage(runtime, signal);
      } else {
        const viewport = await captureViewport(runtime, signal);
        captured = {
          pngBase64: viewport.png.toString("base64"),
          byteLength: viewport.png.byteLength,
          width: viewport.width,
          height: viewport.height,
          clipped: false,
        };
      }
    } finally {
      signal?.removeEventListener("abort", stopFrames);
      stopFrames();
    }
    throwIfAborted(signal);
    const metadata = {
      mimeType: "image/png" as const,
      width: captured.width,
      height: captured.height,
      byteLength: captured.byteLength,
    };
    return {
      structuredContent: {
        tabId: runtime.tabId as BrowserTabId,
        url: boundedUrl(runtime.webContents.getURL()),
        capturedAt:
          new Date().toISOString() as unknown as BrowserScreenshotHostOutput["structuredContent"]["capturedAt"],
        mode: input.fullPage ? "fullPage" : "viewport",
        clipped: captured.clipped,
        image: metadata,
      },
      image: { ...metadata, data: captured.pngBase64 },
    };
  });
