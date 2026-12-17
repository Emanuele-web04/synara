import type { ServerStorageUsage, ServerStorageWorktree } from "@synara/contracts";
import { formatBytes } from "@synara/shared/formatBytes";
import { type CSSProperties, Fragment, type ReactNode, useEffect, useMemo, useState } from "react";

import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { Spinner } from "~/components/ui/spinner";
import { useTranslation } from "~/i18n";
import { ArrowLeftIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { FOCUS_RING_CLASS_NAME } from "~/touchTargetStyles";
import { SettingsCard } from "./SettingsPanelPrimitives";
import { reachableSteps, type StorageZoomStep, worktreesInFocus } from "./storageFocus.logic";
import {
  layoutStorageGraph,
  type Point,
  STORAGE_GRAPH_HEIGHT,
  STORAGE_GRAPH_PATH_BAR,
  type StorageRingTone,
  type StorageTone,
} from "./storageGraph.logic";
import { STORAGE_TONE_COLOR } from "./StorageGraphNodes";
import {
  storageBytesByTone,
  StorageFilesScene,
  StorageFocusedScene,
  storageFocusName,
  type StorageSceneProps,
  StorageWorktreeScene,
} from "./StorageGraphScene";
import { type LiveStorageChat, summarizeSafeWorktrees } from "./storageSettings.logic";

const LEGEND_LABEL: Record<StorageTone, string> = {
  running: "settings:storage_toneRunning",
  safe: "settings:storage_statusSafe",
  unsaved: "settings:storage_toneCheckFirst",
  idle: "settings:storage_toneInUse",
  unchecked: "settings:storage_statusChecking",
};

const LEGEND_TONES = ["running", "safe", "unsaved", "idle", "unchecked"] as const;

const CANVAS_STYLE: CSSProperties = {
  height: STORAGE_GRAPH_HEIGHT,
  backgroundImage:
    "radial-gradient(color-mix(in srgb, var(--foreground) 9%, transparent) 1px, transparent 1.3px)",
  backgroundSize: "20px 20px",
};

const FREED_SETTLE_MS = 1_200;
const ZOOM_LEAVE_MS = 360;
const ZOOM_SMALL = 0.3;
const ZOOM_LARGE = 2.2;

type Steps = ReadonlyArray<StorageZoomStep>;

const OVERVIEW: Steps = [];

const sceneKey = (steps: Steps) => ["overview", ...steps.map(({ focus }) => focus.id)].join("\n");

interface ZoomState {
  readonly steps: Steps;
  readonly leaving: Steps | null;
  readonly motion: { readonly zoomingIn: boolean; readonly origin: Point } | null;
}

function zoomStyle(
  motion: NonNullable<ZoomState["motion"]>,
  leaving: boolean,
): CSSProperties & { readonly "--scene-zoom": number } {
  return {
    transformOrigin: `${motion.origin.x}px ${motion.origin.y}px`,
    "--scene-zoom": motion.zoomingIn === leaving ? ZOOM_LARGE : ZOOM_SMALL,
  };
}

function GraphPath({
  steps,
  worktrees,
  onGoTo,
}: {
  readonly steps: Steps;
  readonly worktrees: ReadonlyArray<ServerStorageWorktree>;
  readonly onGoTo: (depth: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t("settings:storage_zoomPath")}
      className="absolute top-0 left-0 flex items-center gap-1 ps-2.5 text-ui-sm text-muted-foreground"
      style={{ height: STORAGE_GRAPH_PATH_BAR.height, maxWidth: STORAGE_GRAPH_PATH_BAR.width }}
    >
      <IconButton label={t("common:app_back")} onClick={() => onGoTo(steps.length - 1)}>
        <ArrowLeftIcon />
      </IconButton>
      <button
        type="button"
        className={cn("rounded-sm px-1 hover:text-foreground", FOCUS_RING_CLASS_NAME)}
        onClick={() => onGoTo(0)}
      >
        Synara
      </button>
      {steps.map(({ focus }, index) => {
        const name = storageFocusName(t, focus, worktrees);
        return (
          <Fragment key={focus.id}>
            <span aria-hidden>/</span>
            {index === steps.length - 1 ? (
              <span aria-current="location" className="min-w-0 truncate px-1 text-foreground">
                {name}
              </span>
            ) : (
              <button
                type="button"
                className={cn(
                  "min-w-0 truncate rounded-sm px-1 hover:text-foreground",
                  FOCUS_RING_CLASS_NAME,
                )}
                onClick={() => onGoTo(index + 1)}
              >
                {name}
              </button>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}

function GraphLegend({
  bytesByTone,
  highlight,
  onHighlight,
  onOpenFiles,
}: {
  readonly bytesByTone: ReadonlyMap<StorageRingTone, number>;
  readonly highlight: StorageTone | null;
  readonly onHighlight: (tone: StorageTone | null) => void;
  readonly onOpenFiles: (() => void) | null;
}) {
  const { t } = useTranslation();
  const entry = (tone: StorageRingTone, label: string) => (
    <>
      <span
        aria-hidden
        className={cn("size-2 rounded-full bg-(--tone)", STORAGE_TONE_COLOR[tone])}
      />
      <span className="text-foreground">{label}</span>
      <span className="text-muted-foreground tabular-nums">
        {formatBytes(bytesByTone.get(tone) ?? 0)}
      </span>
    </>
  );
  const itemClassName = cn(
    "flex h-6 items-center gap-1.5 rounded-full px-2 transition-[background-color,opacity]",
    FOCUS_RING_CLASS_NAME,
  );
  return (
    <ul className="flex flex-wrap gap-x-1 gap-y-1 text-ui-sm">
      {LEGEND_TONES.flatMap((tone) =>
        bytesByTone.get(tone) ? (
          <li key={tone}>
            <button
              type="button"
              aria-pressed={highlight === tone}
              className={cn(
                itemClassName,
                "hover:bg-foreground/6 aria-pressed:bg-foreground/10",
                highlight !== null && highlight !== tone && "opacity-50 hover:opacity-100",
              )}
              onClick={() => onHighlight(highlight === tone ? null : tone)}
            >
              {entry(tone, t(LEGEND_LABEL[tone]))}
            </button>
          </li>
        ) : (
          []
        ),
      )}
      {bytesByTone.get("files") ? (
        <li>
          {onOpenFiles === null ? (
            <span className={itemClassName}>
              {entry("files", t("settings:storage_otherFiles"))}
            </span>
          ) : (
            <button
              type="button"
              className={cn(itemClassName, "hover:bg-foreground/6")}
              onClick={onOpenFiles}
            >
              {entry("files", t("settings:storage_otherFiles"))}
            </button>
          )}
        </li>
      ) : null}
    </ul>
  );
}

export function StorageGraph({
  usage,
  width,
  liveChats,
  chatTitles,
  describeChats,
  busy,
  onDelete,
  onDeleteSafe,
  onDeleteLogs,
  fallback,
}: {
  readonly usage: ServerStorageUsage;
  readonly width: number;
  readonly liveChats: ReadonlyMap<string, LiveStorageChat>;
  readonly chatTitles: ReadonlyMap<string, string>;
  readonly describeChats: (worktree: ServerStorageWorktree) => string | null;
  readonly busy: boolean;
  readonly onDelete: (worktree: ServerStorageWorktree) => void;
  readonly onDeleteSafe: (paths: ReadonlyArray<string>, bytes: number) => void;
  readonly onDeleteLogs: () => void;
  readonly fallback: ReactNode;
}) {
  const { t } = useTranslation();
  const cleanup = usage.cleanup?.target === "worktrees" ? usage.cleanup : null;
  const cleaning = cleanup?.running === true;

  // Bubbles keep their places while worktrees disappear, then the rest closes the gaps once.
  const [frozen, setFrozen] = useState<{
    readonly cleanupId: string;
    readonly worktrees: ReadonlyArray<ServerStorageWorktree>;
  } | null>(null);
  if (cleaning && frozen?.cleanupId !== cleanup.id) {
    setFrozen({ cleanupId: cleanup.id, worktrees: usage.worktrees });
  }
  useEffect(() => {
    if (cleaning || frozen === null) return;
    const timer = window.setTimeout(() => setFrozen(null), FREED_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [cleaning, frozen]);

  const [zoom, setZoom] = useState<ZoomState>({ steps: OVERVIEW, leaving: null, motion: null });
  useEffect(() => {
    if (zoom.leaving === null) return;
    const timer = window.setTimeout(
      () => setZoom((current) => ({ ...current, leaving: null })),
      ZOOM_LEAVE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [zoom.leaving]);
  const [highlight, setHighlight] = useState<StorageTone | null>(null);

  const runningKey = [...liveChats.keys()].toSorted().join("\n");
  const placedWorktrees = frozen?.worktrees ?? usage.worktrees;
  const overview = useMemo(
    () =>
      layoutStorageGraph({
        worktrees: placedWorktrees,
        runningPaths: new Set(runningKey.split("\n")),
        width,
        height: STORAGE_GRAPH_HEIGHT,
      }),
    [placedWorktrees, runningKey, width],
  );
  if (overview === null) return fallback;

  const steps = reachableSteps(zoom.steps, placedWorktrees);
  const focus = steps.at(-1)?.focus ?? null;
  const bytesByTone = storageBytesByTone({
    usage,
    placedWorktrees,
    focus,
    runningPaths: new Set(liveChats.keys()),
  });
  const shownHighlight = highlight !== null && bytesByTone.get(highlight) ? highlight : null;
  const safe = summarizeSafeWorktrees(worktreesInFocus(usage.worktrees, focus));

  const goTo = (next: Steps) => {
    const zoomingIn = next.length > steps.length;
    const origin = (zoomingIn ? next.at(-1) : steps[next.length])?.origin;
    if (origin) setZoom({ steps: next, leaving: steps, motion: { zoomingIn, origin } });
  };
  const goToDepth = (depth: number) => goTo(steps.slice(0, depth));

  const sceneProps: Omit<StorageSceneProps, "focusOnMount"> = {
    usage,
    placedWorktrees,
    width,
    liveChats,
    chatTitles,
    describeChats,
    busy,
    highlight: shownHighlight,
    onDelete,
    onDeleteLogs,
    onZoomIn: (added) => goTo([...steps, ...added]),
    onBack: () => goToDepth(steps.length - 1),
  };
  const currentKey = sceneKey(steps);
  const openedByUser = zoom.motion !== null && currentKey === sceneKey(zoom.steps);
  const planes = [
    ...(zoom.leaving !== null && sceneKey(zoom.leaving) !== currentKey
      ? [{ key: sceneKey(zoom.leaving), steps: zoom.leaving, leaving: true }]
      : []),
    { key: currentKey, steps, leaving: false },
  ];

  return (
    <div className="space-y-3">
      <SettingsCard divided={false}>
        <div
          role="group"
          aria-label={t("settings:storage_graphLabel")}
          className="relative overflow-hidden bg-background"
          style={CANVAS_STYLE}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || steps.length === 0) return;
            if (!event.currentTarget.contains(event.target as Node)) return;
            event.preventDefault();
            event.stopPropagation();
            goToDepth(steps.length - 1);
          }}
        >
          {planes.map((plane) => {
            const planeFocus = plane.steps.at(-1)?.focus ?? null;
            const props = { ...sceneProps, focusOnMount: openedByUser && !plane.leaving };
            return (
              <div
                key={plane.key}
                inert={plane.leaving}
                className={cn(
                  "absolute inset-0",
                  zoom.motion !== null && (plane.leaving ? "scene-zoom-leave" : "scene-zoom-enter"),
                )}
                style={zoom.motion === null ? undefined : zoomStyle(zoom.motion, plane.leaving)}
              >
                {planeFocus === null ? (
                  <StorageWorktreeScene {...props} layout={overview} focus={null} />
                ) : planeFocus.kind === "files" ? (
                  <StorageFilesScene {...props} />
                ) : (
                  <StorageFocusedScene {...props} focus={planeFocus} />
                )}
              </div>
            );
          })}
          {steps.length > 0 ? (
            <GraphPath steps={steps} worktrees={usage.worktrees} onGoTo={goToDepth} />
          ) : null}
          {cleaning || safe.paths.length > 0 ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
              <div className="pointer-events-auto flex h-11 items-center gap-3 rounded-full border border-border bg-popover ps-4 pe-1.5 text-ui text-foreground tabular-nums shadow-lg">
                {cleaning ? (
                  <span role="status" className="flex items-center gap-2 pe-2.5">
                    <Spinner className="size-3.5" />
                    {t("settings:storage_deletingProgress", {
                      completed: cleanup.completed,
                      total: cleanup.total,
                    })}
                  </span>
                ) : (
                  <>
                    {t("settings:storage_safeCount", { count: safe.paths.length })}
                    <Button
                      size="sm"
                      shape="capsule"
                      variant="prominent"
                      disabled={busy || usage.scan !== null}
                      onClick={() => onDeleteSafe(safe.paths, safe.bytes)}
                    >
                      {t("settings:storage_freeUp", { size: formatBytes(safe.bytes) })}
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </SettingsCard>
      <GraphLegend
        bytesByTone={bytesByTone}
        highlight={shownHighlight}
        onHighlight={setHighlight}
        onOpenFiles={
          focus === null
            ? () => goTo([{ focus: { kind: "files", id: "files" }, origin: overview.core }])
            : null
        }
      />
    </div>
  );
}
