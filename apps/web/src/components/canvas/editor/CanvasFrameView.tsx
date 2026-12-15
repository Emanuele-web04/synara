import type { DesignFrame } from "@synara/contracts";
import { memo, useLayoutEffect, useRef } from "react";
import { useTranslation } from "~/i18n";
import {
  attachDesignFrameRenderer,
  type DesignFrameRenderer,
  type DesignRenderContext,
} from "~/lib/designCanvas";
import { ImageIcon, LockIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { TreeRowRenameInput } from "../../ui/TreeRow";
import { CanvasAgentRain, rememberRemovedLayers, useFadePresence } from "./CanvasAgentActivity";
import type { FrameDom } from "./CanvasEditorContext";
import { FRAME_HOST_ATTRIBUTE } from "./canvasSelection";

const LABEL_INSET = 6;
/** The label row's height on screen (22px row and 3px gap), for the room it needs above a frame. */
export const CANVAS_FRAME_LABEL_HEIGHT = 25;
const LABEL_SIZE_MIN_WIDTH = 160;

export const CanvasFrameView = memo(function CanvasFrameView({
  frame,
  context,
  zoom,
  selected,
  hovered,
  agentActive,
  agentName = null,
  cover = false,
  labelHidden = false,
  canRename = false,
  editingLayerId = null,
  renaming = false,
  onRename,
  onRenameDone,
  onRegister,
}: {
  frame: DesignFrame;
  context: DesignRenderContext;
  zoom: number;
  selected: boolean;
  hovered: boolean;
  agentActive: boolean;
  agentName?: string | null;
  cover?: boolean;
  labelHidden?: boolean;
  canRename?: boolean;
  editingLayerId?: string | null;
  renaming?: boolean;
  onRename?: (frameId: string, title: string | null) => void;
  onRenameDone?: () => void;
  onRegister: (frameId: string, dom: FrameDom | null) => void;
}) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const renderer = useRef<{ shadow: ShadowRoot; frame: DesignFrameRenderer } | null>(null);
  const registered = useRef<string | null>(null);
  useLayoutEffect(() => {
    const element = host.current!;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: "open" });
    if (renderer.current?.shadow !== shadow)
      renderer.current = { shadow, frame: attachDesignFrameRenderer(shadow) };
    return () => {
      registered.current = null;
      onRegister(frame.id, null);
    };
  }, [frame.id, onRegister]);
  const previousLayers = useRef(frame.layers);
  useLayoutEffect(() => {
    const current = renderer.current;
    if (!current) return;
    if (previousLayers.current !== frame.layers) {
      const kept = new Set(frame.layers.nodes.map((node) => node.id));
      const gone = previousLayers.current.nodes.flatMap((node) => {
        if (node.type !== "element" || kept.has(node.id)) return [];
        const element = current.frame.element(node.id);
        return element ? [[node.id, element] as const] : [];
      });
      if (gone.length) rememberRemovedLayers(frame, current.frame.root, gone);
      previousLayers.current = frame.layers;
    }
    const changed = current.frame.update(frame, context, { skipLayerId: editingLayerId });
    if (!changed && registered.current === frame.id) return;
    registered.current = frame.id;
    onRegister(frame.id, {
      host: host.current!,
      shadow: current.shadow,
      root: current.frame.root,
      layer: current.frame.element,
      restore: current.frame.restore,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame.layers, frame.style, frame.id, context, editingLayerId, onRegister]);
  // The live `--canvas-zoom` keeps the label right mid pan/zoom; `100%` follows the frame width while resizing.
  const labelWidth = frame.width * zoom;
  const locked = frame.locked === true;
  const liveZoom = `var(--canvas-zoom, ${zoom})`;
  const rain = useFadePresence(agentActive);
  return (
    <div
      className="absolute"
      style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}
    >
      <div
        data-canvas-frame-label={frame.id}
        className={cn(
          "group/frame-label absolute bottom-full flex origin-bottom-left cursor-default items-center pb-[3px] whitespace-nowrap select-none",
          labelHidden && !selected && !renaming && "hidden",
        )}
        style={{
          left: `calc(${-LABEL_INSET}px / ${liveZoom})`,
          width: `calc(100% * ${liveZoom} + ${LABEL_INSET * 2}px)`,
          transform: `scale(calc(1 / ${liveZoom}))`,
        }}
      >
        <div
          className={cn(
            "flex h-[22px] min-w-0 items-center gap-1.5 rounded-md px-1.5 text-ui-sm",
            selected
              ? "text-(--canvas-accent)"
              : locked
                ? "text-muted-foreground"
                : hovered
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
          )}
        >
          {cover && (
            <span
              role="img"
              aria-label={t("workspace:canvasCoverMarker")}
              data-canvas-cover-marker=""
              className="flex shrink-0"
            >
              <ImageIcon aria-hidden className="size-3" strokeWidth={2} />
            </span>
          )}
          {renaming && onRename ? (
            <span data-canvas-ui="" className="flex w-40 min-w-0">
              <TreeRowRenameInput
                defaultValue={frame.title}
                label={t("workspace:canvasRenameFrame")}
                maxLength={120}
                onCancel={() => onRename(frame.id, null)}
                onCommit={(value) => onRename(frame.id, value)}
                onDone={onRenameDone}
              />
            </span>
          ) : (
            <span className="truncate">{frame.title}</span>
          )}
          {locked && (
            <span
              role="img"
              aria-label={t("workspace:canvasFlagLocked")}
              data-canvas-frame-locked=""
              className="flex shrink-0"
            >
              <LockIcon className="size-3" strokeWidth={2} />
            </span>
          )}
          {agentName && agentActive && (
            <span className="min-w-0 shrink-0 truncate text-ui-xs text-muted-foreground">
              {agentName}
            </span>
          )}
          {canRename && !locked && !renaming && (
            <span className="ms-0.5 hidden shrink-0 text-ui-xs text-[var(--color-text-foreground-tertiary)] group-hover/frame-label:inline">
              {t("workspace:canvasFrameRenameHint")}
            </span>
          )}
        </div>
        {rain.mounted ? (
          <CanvasAgentRain visible={rain.visible} className="ms-auto flex-1 pe-1" />
        ) : (
          !selected &&
          labelWidth >= LABEL_SIZE_MIN_WIDTH && (
            <span className="ms-auto shrink-0 pe-1.5 text-ui-xs text-[var(--color-text-foreground-tertiary)] tabular-nums group-hover/frame-label:hidden">
              {Math.round(frame.width)} × {Math.round(frame.height)}
            </span>
          )
        )}
      </div>
      <div ref={host} {...{ [FRAME_HOST_ATTRIBUTE]: frame.id }} className="size-full" />
    </div>
  );
});
