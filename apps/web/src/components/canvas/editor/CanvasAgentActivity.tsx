import type { DesignFrame } from "@synara/contracts";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import {
  canvasActivityKey,
  FRAME_ACTIVITY_KEY,
  useCanvasActivityStore,
  type CanvasAgentActivityKind,
} from "../canvasStores";
import type { CanvasEditorApi } from "./CanvasEditorContext";
import { elementBox, screenToWorldRect, type WorldRect } from "./canvasMeasure";

export const AGENT_FADE_MS = 400;
export const REVEAL_DURATIONS: Readonly<Record<CanvasAgentActivityKind, number>> = {
  read: 1500,
  write: 1500,
  edit: 1000,
  delete: 800,
};
const RAIN_COLUMNS = 32;
const RAIN_ROWS = 2;

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function useFadePresence(active: boolean, ms = AGENT_FADE_MS) {
  const [mounted, setMounted] = useState(active);
  const [visible, setVisible] = useState(active);
  if (active && !mounted) setMounted(true);
  if (!active && visible) setVisible(false);
  useEffect(() => {
    if (active) {
      const id = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(id);
    }
    const timer = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return { mounted: mounted || active, visible: visible && active };
}

const fadeStyle = (visible: boolean): CSSProperties => ({ opacity: visible ? 1 : 0 });
const FADE_CLASS_NAME = "transition-opacity duration-400 ease-out motion-reduce:transition-none";

const boxStyle = (rect: WorldRect): CSSProperties => ({
  left: `calc(var(--canvas-x) + (${rect.x}px + var(--canvas-box-dx, 0px)) * var(--canvas-zoom))`,
  top: `calc(var(--canvas-y) + (${rect.y}px + var(--canvas-box-dy, 0px)) * var(--canvas-zoom))`,
  width: `calc(${rect.width}px * var(--canvas-zoom))`,
  height: `calc(${rect.height}px * var(--canvas-zoom))`,
});

function AgentOutline({
  frame,
  active,
  radius,
}: {
  frame: DesignFrame;
  active: boolean;
  radius: string;
}) {
  const { mounted, visible } = useFadePresence(active);
  if (!mounted) return null;
  return (
    <div
      data-canvas-box={`frame:${frame.id}`}
      data-canvas-agent-outline={frame.id}
      className={cn("absolute", FADE_CLASS_NAME)}
      style={{ ...boxStyle(frame), ...fadeStyle(visible) }}
    >
      <div
        className="absolute -inset-px animate-[canvas-agent-pulse_1.6s_ease-in-out_infinite] border-[1.5px] border-(--canvas-agent) motion-reduce:animate-none"
        style={{ borderRadius: `calc(${radius} * var(--canvas-zoom))` }}
      />
    </div>
  );
}

export const CanvasAgentOutlines = memo(function CanvasAgentOutlines({
  frames,
  agentFrames,
  radii,
}: {
  frames: readonly DesignFrame[];
  agentFrames: ReadonlySet<string>;
  radii: Readonly<Record<string, string>>;
}) {
  const [listed, setListed] = useState<ReadonlySet<string>>(agentFrames);
  const missing = [...agentFrames].filter((id) => !listed.has(id));
  if (missing.length) setListed(new Set([...listed, ...missing]));
  useEffect(() => {
    const timer = setTimeout(
      () =>
        setListed((current) => {
          const kept = [...current].filter((id) => agentFrames.has(id));
          return kept.length === current.size ? current : new Set(kept);
        }),
      AGENT_FADE_MS,
    );
    return () => clearTimeout(timer);
  }, [agentFrames]);
  return (
    <>
      {[...listed].map((frameId) => {
        const frame = frames.find((item) => item.id === frameId);
        return frame ? (
          <AgentOutline
            key={frameId}
            frame={frame}
            active={agentFrames.has(frameId)}
            radius={radii[frameId] ?? "0px"}
          />
        ) : null;
      })}
    </>
  );
});

export function CanvasAgentRain({
  muted = false,
  visible = true,
  className,
}: {
  muted?: boolean;
  visible?: boolean;
  className?: string;
}) {
  const dots = [];
  for (let column = 0; column < RAIN_COLUMNS; column++)
    for (let row = 0; row < RAIN_ROWS; row++)
      dots.push(
        <span
          key={`${column}:${row}`}
          className={cn(
            "size-[2px] animate-[canvas-agent-rain_1.2s_linear_infinite] rounded-full motion-reduce:animate-none motion-reduce:opacity-60",
            muted ? "bg-muted-foreground" : "bg-(--canvas-agent)",
          )}
          style={{ animationDelay: `${-((column * 7 + row * 5) % 12) / 10}s` }}
        />,
      );
  return (
    <span
      aria-hidden
      data-canvas-agent-rain=""
      className={cn("flex min-w-0 shrink justify-end overflow-hidden", FADE_CLASS_NAME, className)}
      style={fadeStyle(visible)}
    >
      <span
        className="grid shrink-0 grid-flow-col gap-[2px]"
        style={{
          gridTemplateRows: `repeat(${RAIN_ROWS}, 2px)`,
          direction: "rtl",
        }}
      >
        {dots}
      </span>
    </span>
  );
}

export type CanvasAgentIndicatorScope = "page" | "frame" | "work" | "otherPage";

const INDICATOR_LABEL_KEYS: Readonly<Record<CanvasAgentIndicatorScope, string>> = {
  page: "workspace:canvasAgentWorking",
  frame: "workspace:canvasAgentWorkingFrame",
  work: "workspace:canvasAgentWorkingWork",
  otherPage: "workspace:canvasAgentWorkingOtherPage",
};

export function CanvasAgentPageIndicator({
  scope = "page",
  visible = true,
  className,
}: {
  scope?: CanvasAgentIndicatorScope;
  visible?: boolean;
  className?: string | undefined;
}) {
  const { t } = useTranslation();
  const label = t(INDICATOR_LABEL_KEYS[scope]);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-canvas-page-activity={scope}
      className={cn("flex w-3.5 shrink-0", className)}
    >
      <CanvasAgentRain muted visible={visible} className="w-full" />
    </span>
  );
}

export function CanvasAgentIndicator({
  active,
  scope,
  className,
}: {
  active: boolean;
  scope: CanvasAgentIndicatorScope;
  className?: string;
}) {
  const { mounted, visible } = useFadePresence(active);
  return mounted ? (
    <CanvasAgentPageIndicator scope={scope} visible={visible} className={className} />
  ) : null;
}

export function CanvasAgentIconSlot({
  active,
  scope,
  icon,
  className,
}: {
  active: boolean;
  scope: CanvasAgentIndicatorScope;
  icon: ReactNode;
  className?: string;
}) {
  const { mounted, visible } = useFadePresence(active);
  if (!mounted) return icon;
  return (
    <span
      data-canvas-agent-slot=""
      className={cn("relative flex shrink-0 items-center justify-center", className)}
    >
      <span aria-hidden className={cn("flex", FADE_CLASS_NAME)} style={fadeStyle(!visible)}>
        {icon}
      </span>
      <span className="absolute inset-0 flex items-center justify-center">
        <CanvasAgentPageIndicator scope={scope} visible={visible} />
      </span>
    </span>
  );
}

const removed = new Map<string, { rect: WorldRect; at: number }>();
const REMOVED_TTL_MS = 5000;
const removedKey = (frameId: string, layerId: string) => `${frameId}/${layerId}`;

/** Remembers removed layers' positions so a delete event arriving after the DOM change can still flash there. */
export function rememberRemovedLayers(
  frame: Pick<DesignFrame, "id" | "width">,
  root: HTMLElement,
  elements: Iterable<readonly [string, Element]>,
) {
  const now = Date.now();
  for (const [key, entry] of removed) if (now - entry.at > REMOVED_TTL_MS) removed.delete(key);
  const origin = root.getBoundingClientRect();
  const scale = origin.width > 0 ? origin.width / frame.width : 1;
  let count = 0;
  for (const [layerId, element] of elements) {
    if (++count > 200) break;
    const box = elementBox(element, origin);
    if (!box) continue;
    removed.set(removedKey(frame.id, layerId), {
      at: now,
      rect: {
        x: box.x / scale,
        y: box.y / scale,
        width: box.width / scale,
        height: box.height / scale,
      },
    });
  }
}

const REVEAL_TINT: Readonly<Record<CanvasAgentActivityKind, string>> = {
  read: "color-mix(in oklch, var(--canvas-agent) 12%, transparent)",
  write: "color-mix(in oklch, var(--canvas-agent) 22%, transparent)",
  edit: "color-mix(in oklch, var(--canvas-agent) 22%, transparent)",
  delete: "color-mix(in oklch, var(--destructive) 22%, transparent)",
};

const clip = (rect: WorldRect, outer: WorldRect): WorldRect | null => {
  const x = Math.max(rect.x, outer.x);
  const y = Math.max(rect.y, outer.y);
  const right = Math.min(rect.x + rect.width, outer.x + outer.width);
  const bottom = Math.min(rect.y + rect.height, outer.y + outer.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
};

export function CanvasAgentReveals({
  editor,
  container,
  viewport,
}: {
  editor: Pick<CanvasEditorApi, "work" | "page" | "elementFor" | "frame" | "camera">;
  container: RefObject<HTMLElement | null>;
  viewport: RefObject<HTMLElement | null>;
}) {
  const latest = useRef(editor);
  useLayoutEffect(() => {
    latest.current = editor;
  });
  useEffect(() => {
    const seen = new Map<string, number>();
    const flash = (frameId: string, layerId: string, kind: CanvasAgentActivityKind) => {
      const host = container.current;
      const element = viewport.current;
      const { elementFor, frame: frameOf, camera } = latest.current;
      const frame = frameOf(frameId);
      if (!host || !element || !frame) return;
      const frameRect = { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
      let rect: WorldRect | null = null;
      if (layerId === FRAME_ACTIVITY_KEY) rect = frameRect;
      else if (kind === "delete") {
        const known = removed.get(removedKey(frameId, layerId));
        if (known)
          rect = {
            x: frame.x + known.rect.x,
            y: frame.y + known.rect.y,
            width: known.rect.width,
            height: known.rect.height,
          };
      } else {
        const layer = elementFor({ kind: "layer", frameId, layerId });
        const box = layer ? elementBox(layer, element.getBoundingClientRect()) : null;
        rect = box ? screenToWorldRect(box, camera.get()) : null;
        if (layer && kind === "write")
          layer.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], {
            duration: REVEAL_DURATIONS.write,
            easing: "ease-out",
          });
      }
      const shown = rect ? clip(rect, frameRect) : null;
      if (!shown) return;
      const overlay = host.ownerDocument.createElement("div");
      overlay.dataset.canvasReveal = kind;
      overlay.className = "pointer-events-none absolute";
      Object.assign(overlay.style, boxStyle(shown), { background: REVEAL_TINT[kind] });
      host.append(overlay);
      const animation = overlay.animate(
        [{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 0 }],
        {
          duration: REVEAL_DURATIONS[kind],
          easing: "ease-out",
        },
      );
      animation.addEventListener("finish", () => overlay.remove());
      animation.addEventListener("cancel", () => overlay.remove());
    };
    const run = (state: ReturnType<typeof useCanvasActivityStore.getState>) => {
      if (reducedMotion()) return;
      const { work, page } = latest.current;
      const frames = state.layers[canvasActivityKey(work.id, page.id)] ?? {};
      for (const [frameId, layers] of Object.entries(frames))
        for (const [layerId, entry] of Object.entries(layers)) {
          const key = `${frameId}/${layerId}`;
          if ((seen.get(key) ?? 0) >= entry.at) continue;
          seen.set(key, entry.at);
          if (Date.now() - entry.at > 1000) continue;
          requestAnimationFrame(() => flash(frameId, layerId, entry.kind));
        }
    };
    const initial = useCanvasActivityStore.getState();
    const { work, page } = latest.current;
    for (const [frameId, layers] of Object.entries(
      initial.layers[canvasActivityKey(work.id, page.id)] ?? {},
    ))
      for (const [layerId, entry] of Object.entries(layers))
        seen.set(`${frameId}/${layerId}`, entry.at);
    return useCanvasActivityStore.subscribe(run);
  }, [container, viewport]);
  return null;
}
