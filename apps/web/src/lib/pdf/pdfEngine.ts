// Legacy pdfjs-dist build: the modern one needs Map.getOrInsertComputed, missing in Electron Chromium; legacy polyfills it.

// Vite emits the worker as a standalone asset and returns its URL; bundling it this way is what survives Electron packaging.
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from "pdfjs-dist";

export type { PDFDocumentProxy, PDFPageProxy, PageViewport };

type PdfjsModule = typeof import("pdfjs-dist");

let modulePromise: Promise<PdfjsModule> | null = null;

async function loadPdfjs(): Promise<PdfjsModule> {
  if (!modulePromise) {
    modulePromise = import("pdfjs-dist/legacy/build/pdf.mjs").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      return pdfjs as unknown as PdfjsModule;
    });
  }
  return modulePromise;
}

/** The file is fetched in-process rather than range-requested by pdf.js, keeping the same-origin auth token and Electron protocol path simple. */
export async function loadPdfDocument(data: ArrayBuffer): Promise<PDFDocumentProxy> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data });
  return task.promise;
}

export interface RenderedTextLayer {
  promise: Promise<void>;
  cancel: () => void;
}

/** The container must carry the --scale-factor CSS var (.pdf-viewer-page sets it) so pdf.js positions text runs over the canvas. */
export async function renderPageTextLayer(options: {
  page: PDFPageProxy;
  viewport: PageViewport;
  container: HTMLElement;
}): Promise<RenderedTextLayer> {
  const pdfjs = await loadPdfjs();
  const textLayer = new pdfjs.TextLayer({
    textContentSource: options.page.streamTextContent({ includeMarkedContent: true }),
    container: options.container,
    viewport: options.viewport,
  });
  return { promise: textLayer.render(), cancel: () => textLayer.cancel() };
}
