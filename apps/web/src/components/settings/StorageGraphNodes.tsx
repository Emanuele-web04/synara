import { formatBytes } from "@synara/shared/formatBytes";
import { type ComponentProps, type CSSProperties, type ReactNode, useEffect, useRef } from "react";

import { THREAD_STATUS_LABEL_KEYS } from "~/components/Sidebar.logic";
import { useNowMs } from "~/hooks/useNowMs";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { formatClockElapsed } from "~/session-logic";
import { FOCUS_RING_CLASS_NAME } from "~/touchTargetStyles";
import {
  type Point,
  STORAGE_GRAPH_HUB_HEIGHT,
  type StorageGraphCore,
  type StorageGraphHub,
  type StorageGraphPlacement,
  type StorageRingTone,
  type StorageTone,
} from "./storageGraph.logic";
import type { LiveStorageChat } from "./storageSettings.logic";

export const STORAGE_TONE_COLOR: Record<StorageRingTone, string> = {
  running: "[--tone:#257de0] dark:[--tone:#338ced]",
  safe: "[--tone:var(--success)]",
  unsaved: "[--tone:var(--warning)]",
  idle: "[--tone:color-mix(in_srgb,var(--foreground)_45%,var(--background))]",
  unchecked: "[--tone:color-mix(in_srgb,var(--foreground)_28%,var(--background))]",
  files: "[--tone:color-mix(in_srgb,var(--foreground)_18%,var(--background))]",
  freed: "[--tone:color-mix(in_srgb,var(--foreground)_7%,var(--background))]",
};

const SAFE_HATCH_STYLE: CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(135deg, color-mix(in srgb, var(--tone) 32%, transparent) 0 1px, transparent 1px 8px)",
};

const MOVE_CLASS_NAME = "duration-500 ease-out motion-reduce:transition-none";
const DIMMED_CLASS_NAME = "opacity-20";
const PACKET_SIZE = 6;
const PARTICLE_COUNT = 10;

const at = ({ x, y }: Point): CSSProperties => ({ transform: `translate(${x}px, ${y}px)` });

export function GraphLink({
  from,
  to,
  live,
  dimmed,
}: {
  readonly from: Point;
  readonly to: Point;
  readonly live: boolean;
  readonly dimmed: boolean;
}) {
  const path = `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
  const line = {
    d: path,
    style: { d: `path("${path}")` } as CSSProperties,
    className: cn("[transition-property:d]", MOVE_CLASS_NAME),
  };
  const fade = cn("transition-opacity", dimmed && DIMMED_CLASS_NAME);
  if (!live) {
    return (
      <g className={fade}>
        <path {...line} className={cn(line.className, "stroke-foreground/15")} />
      </g>
    );
  }
  return (
    <g className={cn(fade, STORAGE_TONE_COLOR.running)}>
      <path {...line} strokeWidth={6} className={cn(line.className, "stroke-(--tone)/30")} />
      <path
        {...line}
        strokeWidth={1.75}
        strokeDasharray="10 8"
        className={cn(line.className, "stroke-(--tone)")}
      />
    </g>
  );
}

export function GraphPacket({
  from,
  to,
  delayMs,
}: {
  readonly from: Point;
  readonly to: Point;
  readonly delayMs: number;
}) {
  return (
    <span
      className="scene-packet absolute rounded-full bg-[#257de0] dark:bg-white"
      style={
        {
          left: from.x - PACKET_SIZE / 2,
          top: from.y - PACKET_SIZE / 2,
          width: PACKET_SIZE,
          height: PACKET_SIZE,
          animationDelay: `${delayMs}ms`,
          "--scene-travel-x": `${to.x - from.x}px`,
          "--scene-travel-y": `${to.y - from.y}px`,
        } as CSSProperties
      }
    />
  );
}

export interface GraphCoreAction {
  readonly label: string;
  readonly kind: "open" | "back";
  readonly run: () => void;
}

export function GraphCore({
  core,
  ticks,
  scanProgress,
  heading,
  amount,
  caption,
  highlight,
  action,
  focusOnMount,
}: {
  readonly core: StorageGraphCore;
  readonly ticks: ReadonlyArray<StorageRingTone>;
  readonly scanProgress: number | null;
  readonly heading: string;
  readonly amount: string;
  readonly caption: string;
  readonly highlight: StorageTone | null;
  readonly action: GraphCoreAction | null;
  readonly focusOnMount: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusOnMount) button.current?.focus({ preventScroll: true });
  }, [focusOnMount]);
  const size = core.radius * 2;
  const style = {
    left: core.x - core.radius,
    top: core.y - core.radius,
    width: size,
    height: size,
  };
  const className =
    "absolute flex flex-col items-center justify-center rounded-full bg-background text-center";
  const content = (
    <>
      <svg aria-hidden viewBox={`0 0 ${size} ${size}`} className="absolute inset-0 size-full">
        {ticks.map((tone, index) => {
          const lit =
            (scanProgress === null || index / ticks.length < scanProgress) &&
            (highlight === null || highlight === tone);
          const angle = ((index + 0.5) / ticks.length) * 360;
          return (
            <line
              key={angle}
              x1={core.radius}
              x2={core.radius}
              y1={1}
              y2={12}
              strokeWidth={6}
              transform={`rotate(${angle} ${core.radius} ${core.radius})`}
              className={cn(
                STORAGE_TONE_COLOR[tone],
                "stroke-(--tone) transition-[stroke,opacity]",
                MOVE_CLASS_NAME,
                !lit && "opacity-25",
              )}
            />
          );
        })}
      </svg>
      <span className="max-w-[138px] truncate text-ui text-muted-foreground">{heading}</span>
      <span className="text-4xl leading-tight font-semibold tracking-tight text-foreground tabular-nums">
        {amount}
      </span>
      <span className="max-w-[146px] text-ui-sm text-muted-foreground tabular-nums">{caption}</span>
    </>
  );
  if (action === null) {
    return (
      <div className={className} style={style}>
        {content}
      </div>
    );
  }
  return (
    <button
      ref={button}
      type="button"
      aria-label={`${heading}, ${amount} ${caption}. ${action.label}`}
      title={action.label}
      className={cn(
        className,
        "transition-[scale] duration-200 hover:scale-[1.03] motion-reduce:transition-none",
        action.kind === "back" ? "cursor-zoom-out" : "cursor-zoom-in",
        FOCUS_RING_CLASS_NAME,
      )}
      style={style}
      onClick={action.run}
    >
      {content}
    </button>
  );
}

export function GraphHub({
  hub,
  name,
  bytes,
  dimmed,
  onOpen,
}: {
  readonly hub: StorageGraphHub;
  readonly name: string;
  readonly bytes: number;
  readonly dimmed: boolean;
  readonly onOpen: () => void;
}) {
  const { t } = useTranslation();
  const size = bytes === 0 ? "–" : formatBytes(bytes);
  return (
    <div
      className={cn(
        "absolute top-0 left-0 transition-[transform,opacity]",
        MOVE_CLASS_NAME,
        dimmed && DIMMED_CLASS_NAME,
      )}
      style={at(hub)}
    >
      <button
        type="button"
        aria-label={t("settings:storage_zoomIn", { name, size })}
        title={hub.projects.join(", ")}
        className={cn(
          "absolute flex cursor-zoom-in items-center justify-center gap-2 rounded-full border border-border bg-popover px-3.5 transition-[scale,border-color] duration-200 hover:scale-105 hover:border-foreground/30 motion-reduce:transition-none",
          FOCUS_RING_CLASS_NAME,
        )}
        style={{
          left: -hub.width / 2,
          top: -STORAGE_GRAPH_HUB_HEIGHT / 2,
          width: hub.width,
          height: STORAGE_GRAPH_HUB_HEIGHT,
        }}
        onClick={onOpen}
      >
        <span className="min-w-0 truncate text-ui font-medium text-foreground">{name}</span>
        <span className="shrink-0 text-ui-sm text-muted-foreground tabular-nums">{size}</span>
      </button>
    </div>
  );
}

export function LiveChatStatus({ chat }: { readonly chat: LiveStorageChat }) {
  const { t } = useTranslation();
  const nowMs = useNowMs(chat.startedAt !== null);
  const elapsed =
    chat.startedAt === null
      ? null
      : formatClockElapsed(chat.startedAt, new Date(nowMs).toISOString());
  return (
    <>
      {t(THREAD_STATUS_LABEL_KEYS[chat.status])}
      {elapsed === null ? null : ` · ${elapsed}`}
    </>
  );
}

function FreedParticles({ radius }: { readonly radius: number }) {
  return Array.from({ length: PARTICLE_COUNT }, (_, index) => {
    const angle = (index / PARTICLE_COUNT) * Math.PI * 2;
    const reach = index % 2 === 0 ? 34 : 22;
    return (
      <span
        key={angle}
        aria-hidden
        className="scene-packet absolute size-1 rounded-full bg-success"
        style={
          {
            left: radius + Math.cos(angle) * radius,
            top: radius + Math.sin(angle) * radius,
            animationDuration: "1s",
            animationIterationCount: 1,
            "--scene-travel-x": `${Math.cos(angle) * reach}px`,
            "--scene-travel-y": `${Math.sin(angle) * reach}px`,
          } as CSSProperties
        }
      />
    );
  });
}

export function BubbleButton({
  tone,
  radius,
  className,
  style,
  ...props
}: ComponentProps<"button"> & { readonly tone: StorageRingTone; readonly radius: number }) {
  return (
    <button
      type="button"
      className={cn(
        "absolute inset-0 flex items-center justify-center rounded-full border border-(--tone)",
        "bg-[color-mix(in_srgb,var(--tone)_12%,var(--background))] font-mono text-foreground tabular-nums",
        "transition-[scale,background-color,border-color] duration-200 hover:scale-105 data-popup-open:scale-105 motion-reduce:transition-none",
        radius >= 36
          ? "text-ui-lg"
          : radius >= 27
            ? "text-ui"
            : radius >= 21
              ? "text-ui-sm"
              : "text-ui-xs",
        tone === "safe" && "border-dashed",
        tone === "idle" &&
          "border-(--tone)/60 bg-[color-mix(in_srgb,var(--tone)_14%,var(--background))]",
        tone === "unchecked" && "border-dashed text-muted-foreground",
        tone === "running" &&
          "border-[1.5px] bg-[color-mix(in_srgb,var(--tone)_20%,var(--background))] shadow-[0_0_28px_color-mix(in_srgb,var(--tone)_35%,transparent)]",
        FOCUS_RING_CLASS_NAME,
        className,
      )}
      style={tone === "safe" ? { ...SAFE_HATCH_STYLE, ...style } : style}
      {...props}
    />
  );
}

/** A bubble with its label. `children` is the circle itself; without it the bubble dissolves as freed. */
export function GraphBubble({
  placement,
  radius,
  tone,
  name,
  status,
  labelled,
  grouped = false,
  pulsing = false,
  dimmed = false,
  children,
}: {
  readonly placement: StorageGraphPlacement;
  readonly radius: number;
  readonly tone: StorageRingTone;
  readonly name: string | null;
  readonly status: ReactNode;
  readonly labelled: boolean;
  readonly grouped?: boolean;
  readonly pulsing?: boolean;
  readonly dimmed?: boolean;
  readonly children: ReactNode;
}) {
  const running = tone === "running";
  const freed = children === null;
  const labelGap = radius + (running ? 14 : labelled ? 6 : 4);
  return (
    <div
      className={cn(
        "group/bubble absolute top-0 left-0 transition-[transform,opacity] focus-within:z-10 hover:z-10",
        MOVE_CLASS_NAME,
        STORAGE_TONE_COLOR[tone],
        dimmed && DIMMED_CLASS_NAME,
      )}
      style={at(placement)}
    >
      <div className="scene-rise">
        <div
          className={cn("absolute transition-[left,top,width,height]", MOVE_CLASS_NAME)}
          style={{ left: -radius, top: -radius, width: radius * 2, height: radius * 2 }}
        >
          {freed ? (
            <>
              <span className="absolute inset-0 rounded-full border border-dashed border-foreground/15" />
              <span className="scene-dissolve absolute inset-0 rounded-full border border-success bg-success/20" />
              <FreedParticles radius={radius} />
            </>
          ) : (
            <>
              {pulsing ? (
                <span
                  aria-hidden
                  className="scene-halo absolute -inset-1 rounded-full border-2 border-(--tone)"
                />
              ) : null}
              {grouped ? (
                <span
                  aria-hidden
                  className="absolute -inset-1 rounded-full border border-(--tone)/25"
                />
              ) : null}
              {children}
            </>
          )}
        </div>
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute flex flex-col items-center text-center text-ui-sm transition-[top,bottom,opacity]",
            labelled
              ? MOVE_CLASS_NAME
              : "opacity-0 duration-100 group-focus-within/bubble:opacity-100 group-hover/bubble:opacity-100",
          )}
          style={{
            left: placement.labelShift - placement.labelWidth / 2,
            width: placement.labelWidth,
            ...(placement.labelAbove ? { bottom: labelGap } : { top: labelGap }),
          }}
        >
          {name === null ? null : (
            <span
              className={cn(
                "max-w-full truncate px-1 leading-[17px]",
                labelled
                  ? "bg-background"
                  : "rounded-md border border-border bg-popover px-1.5 py-0.5 text-foreground shadow-md",
                running ? "font-medium text-foreground" : labelled && "text-muted-foreground",
              )}
            >
              {name}
            </span>
          )}
          {status === null || !labelled ? null : (
            <span
              className={cn(
                "max-w-full truncate bg-background px-1 leading-[17px] tabular-nums",
                freed
                  ? "text-muted-foreground"
                  : "text-[color-mix(in_srgb,var(--tone)_70%,var(--foreground))]",
              )}
            >
              {status}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
