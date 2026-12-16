import { clampZoomScale, nextZoomStep, previousZoomStep } from "../zoomScale";

export { formatZoomPercent } from "../zoomScale";

export const PDF_PAGE_MARGIN_PX = 24;

export const PDF_MIN_SCALE = 0.25;
export const PDF_MAX_SCALE = 5;

export const PDF_ZOOM_PRESETS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

export type PdfZoomMode =
  | { readonly type: "fit-width" }
  | { readonly type: "fit-page" }
  | { readonly type: "custom"; readonly scale: number };

export interface PdfPageIntrinsicSize {
  readonly width: number;
  readonly height: number;
}

export interface PdfViewportSize {
  readonly width: number;
  readonly height: number;
}

export function clampPdfScale(scale: number): number {
  return clampZoomScale(scale, PDF_MIN_SCALE, PDF_MAX_SCALE);
}

function fitWidthScale(page: PdfPageIntrinsicSize, container: PdfViewportSize): number {
  const usable = container.width - PDF_PAGE_MARGIN_PX * 2;
  if (usable <= 0 || page.width <= 0) {
    return 1;
  }
  return clampPdfScale(usable / page.width);
}

function fitPageScale(page: PdfPageIntrinsicSize, container: PdfViewportSize): number {
  const usableHeight = container.height - PDF_PAGE_MARGIN_PX * 2;
  if (usableHeight <= 0 || page.height <= 0) {
    return fitWidthScale(page, container);
  }
  return clampPdfScale(Math.min(fitWidthScale(page, container), usableHeight / page.height));
}

export function resolvePdfScale(
  mode: PdfZoomMode,
  page: PdfPageIntrinsicSize | null,
  container: PdfViewportSize | null,
): number {
  if (mode.type === "custom") {
    return clampPdfScale(mode.scale);
  }
  if (!page || !container) {
    return 1;
  }
  return mode.type === "fit-page" ? fitPageScale(page, container) : fitWidthScale(page, container);
}

export function nextZoomScale(scale: number): number {
  return nextZoomStep(scale, PDF_ZOOM_PRESETS, PDF_MIN_SCALE, PDF_MAX_SCALE);
}

export function previousZoomScale(scale: number): number {
  return previousZoomStep(scale, PDF_ZOOM_PRESETS, PDF_MIN_SCALE, PDF_MAX_SCALE);
}
