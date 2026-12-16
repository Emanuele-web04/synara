// FILE: MermaidDiagramViewer.tsx
// Purpose: Zoom, pan, and full-screen controls for a rendered Mermaid diagram.
// Layer: Web markdown presentation component
// Exports: default MermaidDiagramViewer, type MermaidViewImage

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { Maximize2, MinusIcon, PlusIcon, XIcon } from "~/lib/icons";
import { notifyNativeSurfaceOcclusionChange } from "~/lib/nativeSurfaceOcclusion";
import { cn } from "~/lib/utils";
import {
  clampZoomScale,
  formatZoomPercent,
  nextZoomStep,
  previousZoomStep,
} from "../lib/zoomScale";
import { useTranslation } from "~/i18n";
import { Dialog, DialogPopup } from "./ui/dialog";
import { IconButton } from "./ui/icon-button";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const PAN_STEP = 24;
const NO_OFFSET = { x: 0, y: 0 };

export interface MermaidViewImage {
  src: string;
  title: string;
  widthEm: number;
  aspectRatio: number;
}

export default function MermaidDiagramViewer({
  image,
  onImageError,
}: {
  image: MermaidViewImage;
  onImageError: () => void;
}) {
  const [fullscreen, setFullscreen] = useState(false);

  useLayoutEffect(() => {
    if (!fullscreen) {
      return;
    }
    notifyNativeSurfaceOcclusionChange();
    return notifyNativeSurfaceOcclusionChange;
  }, [fullscreen]);

  return (
    <>
      <DiagramSurface
        image={image}
        mode="inline"
        onImageError={onImageError}
        onOpenFullscreen={() => setFullscreen(true)}
      />
      <Dialog open={fullscreen} onOpenChange={setFullscreen}>
        <DialogPopup
          fullScreen
          showCloseButton={false}
          aria-label={image.title}
          className="flex flex-col bg-background text-[var(--color-text-foreground)]"
        >
          <DiagramSurface
            image={image}
            mode="fullscreen"
            onImageError={onImageError}
            onCloseFullscreen={() => setFullscreen(false)}
          />
        </DialogPopup>
      </Dialog>
    </>
  );
}

function DiagramSurface({
  image,
  mode,
  onImageError,
  onOpenFullscreen,
  onCloseFullscreen,
}: {
  image: MermaidViewImage;
  mode: "inline" | "fullscreen";
  onImageError: () => void;
  onOpenFullscreen?: () => void;
  onCloseFullscreen?: () => void;
}) {
  const { t } = useTranslation();
  const fullscreen = mode === "fullscreen";
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState(NO_OFFSET);
  const [dragging, setDragging] = useState(false);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [inlineBase, setInlineBase] = useState<{ width: number; height: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const update = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      setCanvasSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  // Inline diagrams fit the card at 100%. Measure that fitted box so a zoom grows
  // the image's layout size, which keeps the SVG vector-sharp; a CSS scale would
  // rasterize it at the fitted size and blur the result. Observing the image
  // re-measures after a decode, a card resize, or a font change.
  useLayoutEffect(() => {
    if (fullscreen || scale !== 1) {
      return;
    }
    const element = imageRef.current;
    if (!element) {
      return;
    }
    const update = () => {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      // A decode that lands after mount reports 0 for a frame; keep the fallback height.
      if (width <= 0 || height <= 0) {
        return;
      }
      setInlineBase((current) =>
        current && current.width === width && current.height === height
          ? current
          : { width, height },
      );
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fullscreen, scale, image.src]);

  const clampOffset = useCallback(
    (x: number, y: number) => {
      const canvas = canvasRef.current;
      const element = imageRef.current;
      if (!canvas || !element || scale <= 1) {
        return NO_OFFSET;
      }
      const maxX = Math.max(0, (element.offsetWidth - canvas.clientWidth) / 2);
      const maxY = Math.max(0, (element.offsetHeight - canvas.clientHeight) / 2);
      return {
        x: Math.min(maxX, Math.max(-maxX, x)),
        y: Math.min(maxY, Math.max(-maxY, y)),
      };
    },
    [scale],
  );

  // The image changes layout size with the zoom, so clamp after that layout lands.
  useLayoutEffect(() => {
    setOffset((current) => {
      const next = clampOffset(current.x, current.y);
      return next.x === current.x && next.y === current.y ? current : next;
    });
  }, [clampOffset, canvasSize.width, canvasSize.height]);

  const changeZoom = (next: number) => setScale(clampZoomScale(next, MIN_ZOOM, MAX_ZOOM));

  const resetZoom = () => {
    setScale(1);
    setOffset(NO_OFFSET);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (scale <= 1 || event.button !== 0) {
      return;
    }
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointers in tests and some embedded webviews have no capture.
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
    };
    setDragging(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    setOffset(
      clampOffset(
        drag.originX + event.clientX - drag.startX,
        drag.originY + event.clientY - drag.startY,
      ),
    );
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (scale <= 1) {
      return;
    }
    let deltaX = 0;
    let deltaY = 0;
    switch (event.key) {
      case "ArrowLeft":
        deltaX = PAN_STEP;
        break;
      case "ArrowRight":
        deltaX = -PAN_STEP;
        break;
      case "ArrowUp":
        deltaY = PAN_STEP;
        break;
      case "ArrowDown":
        deltaY = -PAN_STEP;
        break;
      default:
        return;
    }
    event.preventDefault();
    setOffset((current) => clampOffset(current.x + deltaX, current.y + deltaY));
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;
    setDragging(false);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // The pointer may already be gone.
    }
  };

  const controls = (
    <div className="flex shrink-0 items-center gap-0.5">
      <IconButton
        label={t("common:viewerToolbar_zoomOut")}
        className={fullscreen ? undefined : "text-white/85"}
        onClick={() => changeZoom(previousZoomStep(scale, ZOOM_STEPS, MIN_ZOOM, MAX_ZOOM))}
        disabled={scale <= MIN_ZOOM}
      >
        <MinusIcon className="size-3" />
      </IconButton>
      <button
        type="button"
        aria-label={t("chat:mermaidResetZoom")}
        title={t("chat:mermaidResetZoom")}
        className={cn(
          "min-w-11 rounded-md px-1 text-ui-xs tabular-nums",
          fullscreen
            ? "text-muted-foreground hover:text-foreground"
            : "text-white/80 hover:text-white",
        )}
        onClick={resetZoom}
      >
        {formatZoomPercent(scale)}
      </button>
      <IconButton
        label={t("common:viewerToolbar_zoomIn")}
        className={fullscreen ? undefined : "text-white/85"}
        onClick={() => changeZoom(nextZoomStep(scale, ZOOM_STEPS, MIN_ZOOM, MAX_ZOOM))}
        disabled={scale >= MAX_ZOOM}
      >
        <PlusIcon className="size-3" />
      </IconButton>
      {fullscreen ? (
        <IconButton label={t("common:app_close")} onClick={onCloseFullscreen}>
          <XIcon className="size-3" />
        </IconButton>
      ) : (
        <IconButton
          label={t("chat:mermaidOpenFullScreen")}
          className="text-white/85"
          onClick={onOpenFullscreen}
        >
          <Maximize2 className="size-3" />
        </IconButton>
      )}
    </div>
  );

  const fitRatio =
    canvasSize.width > 0 && canvasSize.height > 0
      ? Math.min(canvasSize.width / image.aspectRatio, canvasSize.height)
      : 0;
  const hasFullscreenFit = fullscreen && fitRatio > 0;
  const showFit = !fullscreen ? scale === 1 : !hasFullscreenFit;

  let imageStyle: CSSProperties;
  if (!fullscreen) {
    imageStyle =
      scale === 1
        ? { width: `${image.widthEm}em`, height: "auto" }
        : {
            width: (inlineBase?.width ?? image.widthEm * 16) * scale,
            height: inlineBase ? inlineBase.height * scale : "auto",
          };
  } else if (hasFullscreenFit) {
    imageStyle = {
      width: fitRatio * image.aspectRatio * scale,
      height: fitRatio * scale,
    };
  } else {
    imageStyle = {};
  }

  const canvas = (
    <div
      ref={canvasRef}
      data-slot="mermaid-diagram-canvas"
      data-zoom={scale}
      className={cn(
        "relative overflow-hidden",
        fullscreen && "h-full w-full",
        scale > 1 && "cursor-grab touch-none select-none",
        dragging && "cursor-grabbing",
      )}
      style={
        fullscreen
          ? undefined
          : { height: inlineBase ? inlineBase.height : `${image.widthEm / image.aspectRatio}em` }
      }
      tabIndex={scale > 1 ? 0 : -1}
      aria-label={image.title}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <img
        ref={imageRef}
        src={image.src}
        alt={image.title}
        draggable={false}
        className={cn(
          "absolute left-1/2 top-1/2 select-none",
          !showFit
            ? "max-w-none"
            : fullscreen
              ? "max-h-full max-w-full"
              : // The inline height comes from the width; a max-height tied to the
                // canvas would clamp it to zero before the fit is measured.
                "max-w-full",
        )}
        style={{
          ...imageStyle,
          transform: `translate(-50%, -50%) translate3d(${offset.x}px, ${offset.y}px, 0)`,
        }}
        onError={onImageError}
      />
    </div>
  );

  if (fullscreen) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--color-border-light)] px-3 py-1.5">
          <span className="truncate text-ui-sm text-muted-foreground">{image.title}</span>
          {controls}
        </div>
        <div className="min-h-0 flex-1 p-6">{canvas}</div>
      </div>
    );
  }

  return (
    <div className="relative p-3">
      <div className="absolute end-2 top-2 z-10 rounded-full border border-white/15 bg-black/60 px-1 py-0.5 backdrop-blur-sm">
        {controls}
      </div>
      {canvas}
    </div>
  );
}
