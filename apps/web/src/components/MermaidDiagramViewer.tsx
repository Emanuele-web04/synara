// FILE: MermaidDiagramViewer.tsx
// Purpose: Zoom, pan, and full-screen controls for a rendered Mermaid diagram.
// Layer: Web markdown presentation component
// Exports: default MermaidDiagramViewer, type MermaidViewImage

import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { Maximize2, MinusIcon, PlusIcon, XIcon } from "~/lib/icons";
import { notifyNativeSurfaceOcclusionChange } from "~/lib/nativeSurfaceOcclusion";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";
import { Dialog, DialogPopup } from "./ui/dialog";
import { IconButton } from "./ui/icon-button";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const NO_OFFSET = { x: 0, y: 0 };

export interface MermaidViewImage {
  src: string;
  title: string;
  widthEm: number;
  aspectRatio: number;
}

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

function nextZoom(scale: number): number {
  return ZOOM_STEPS.find((step) => step > scale + 0.001) ?? MAX_ZOOM;
}

function previousZoom(scale: number): number {
  for (let index = ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
    const step = ZOOM_STEPS[index];
    if (step !== undefined && step < scale - 0.001) {
      return step;
    }
  }
  return MIN_ZOOM;
}

function zoomPercent(scale: number): string {
  return `${Math.round(scale * 100)}%`;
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
          className="flex flex-col bg-[var(--app-chat-code-surface)] text-[var(--color-text-foreground)]"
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
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState(NO_OFFSET);
  const [dragging, setDragging] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const clampOffset = (x: number, y: number, nextScale: number) => {
    const canvas = canvasRef.current;
    const element = imageRef.current;
    if (!canvas || !element || nextScale <= 1) {
      return NO_OFFSET;
    }
    const maxX = Math.max(0, (element.offsetWidth * nextScale - canvas.clientWidth) / 2);
    const maxY = Math.max(0, (element.offsetHeight * nextScale - canvas.clientHeight) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, x)),
      y: Math.min(maxY, Math.max(-maxY, y)),
    };
  };

  const changeZoom = (next: number) => {
    const clamped = clampZoom(next);
    setScale(clamped);
    setOffset((current) => clampOffset(current.x, current.y, clamped));
  };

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
        scale,
      ),
    );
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
        className={mode === "inline" ? "text-white/85" : undefined}
        onClick={() => changeZoom(previousZoom(scale))}
        disabled={scale <= MIN_ZOOM}
      >
        <MinusIcon className="size-3" />
      </IconButton>
      <button
        type="button"
        aria-label={t("chat:mermaidResetZoom")}
        title={t("chat:mermaidResetZoom")}
        className="min-w-11 rounded-md px-1 text-ui-xs tabular-nums text-white/80 hover:text-white"
        onClick={resetZoom}
      >
        {zoomPercent(scale)}
      </button>
      <IconButton
        label={t("common:viewerToolbar_zoomIn")}
        className={mode === "inline" ? "text-white/85" : undefined}
        onClick={() => changeZoom(nextZoom(scale))}
        disabled={scale >= MAX_ZOOM}
      >
        <PlusIcon className="size-3" />
      </IconButton>
      {mode === "fullscreen" ? (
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

  const canvas = (
    <div
      ref={canvasRef}
      data-slot="mermaid-diagram-canvas"
      className={cn(
        "relative overflow-hidden",
        mode === "inline"
          ? "flex justify-center p-3"
          : "flex min-h-0 flex-1 items-center justify-center p-6",
        scale > 1 && "cursor-grab touch-none select-none",
        dragging && "cursor-grabbing",
      )}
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
          "block select-none",
          mode === "inline" ? "max-w-full" : "max-h-full max-w-full",
        )}
        style={{
          width: mode === "inline" ? `${image.widthEm}em` : undefined,
          aspectRatio: String(image.aspectRatio),
          transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
          transformOrigin: "center",
        }}
        onError={onImageError}
      />
    </div>
  );

  if (mode === "fullscreen") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--color-border-light)] px-3 py-1.5">
          <span className="truncate text-ui-sm text-muted-foreground">{image.title}</span>
          {controls}
        </div>
        {canvas}
      </div>
    );
  }

  return (
    <div className="relative">
      <div className="absolute end-2 top-2 z-10 rounded-full border border-white/15 bg-black/60 px-1 py-0.5 backdrop-blur-sm">
        {controls}
      </div>
      {canvas}
    </div>
  );
}
