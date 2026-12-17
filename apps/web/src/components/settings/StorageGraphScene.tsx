import type { ServerStorageUsage, ServerStorageWorktree } from "@synara/contracts";
import { formatBytes } from "@synara/shared/formatBytes";
import { type ReactNode, useMemo } from "react";

import { THREAD_STATUS_LABEL_KEYS } from "~/components/Sidebar.logic";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { StorageCategoryCard, StorageWorktreeCard } from "./StorageBubbleCard";
import {
  groupStep,
  layoutFocusedStorage,
  projectStep,
  type StorageFocus,
  type StorageZoomStep,
  worktreesInFocus,
} from "./storageFocus.logic";
import {
  formatInStorageUnit,
  isTraceInStorageUnit,
  layoutStorageCategories,
  STORAGE_GRAPH_HEIGHT,
  storageFileCategories,
  type StorageGraphBubble,
  type StorageGraphHub,
  type StorageGraphLayout,
  type StorageRingTone,
  storageRingTicks,
  storageTone,
  type StorageTone,
  type StorageUnit,
  storageUnit,
} from "./storageGraph.logic";
import {
  BubbleButton,
  GraphBubble,
  GraphCore,
  type GraphCoreAction,
  GraphHub,
  GraphLink,
  GraphPacket,
  LiveChatStatus,
} from "./StorageGraphNodes";
import { type LiveStorageChat, STORAGE_CATEGORY_LABEL } from "./storageSettings.logic";
import { worktreeFullName, worktreeStatusPresentation } from "./StorageWorktreeMenu";

const RING_TICKS = 60;

type Translate = ReturnType<typeof useTranslation>["t"];

export interface StorageSceneProps {
  readonly usage: ServerStorageUsage;
  /** Where bubbles are placed; during a cleanup it still holds the worktrees already deleted. */
  readonly placedWorktrees: ReadonlyArray<ServerStorageWorktree>;
  readonly width: number;
  readonly liveChats: ReadonlyMap<string, LiveStorageChat>;
  readonly chatTitles: ReadonlyMap<string, string>;
  readonly describeChats: (worktree: ServerStorageWorktree) => string | null;
  readonly busy: boolean;
  readonly highlight: StorageTone | null;
  readonly focusOnMount: boolean;
  readonly onDelete: (worktree: ServerStorageWorktree) => void;
  readonly onDeleteLogs: () => void;
  readonly onZoomIn: (steps: ReadonlyArray<StorageZoomStep>) => void;
  readonly onBack: () => void;
}

const projectsName = (t: Translate, projects: ReadonlyArray<string>) =>
  projects.length === 1
    ? projects[0]!
    : t("settings:storage_otherProjects", { count: projects.length });

const groupName = (t: Translate, tone: StorageTone, count: number) =>
  t(tone === "unchecked" ? "settings:storage_waitingCount" : "settings:storage_smallerOnes", {
    count,
  });

export function storageFocusName(
  t: Translate,
  focus: StorageFocus,
  worktrees: ReadonlyArray<ServerStorageWorktree>,
): string {
  switch (focus.kind) {
    case "project":
      return projectsName(t, focus.projects);
    case "group":
      return groupName(t, focus.tone, worktreesInFocus(worktrees, focus).length);
    case "files":
      return t("settings:storage_otherFiles");
  }
}

const sumBytes = (entries: ReadonlyArray<{ readonly bytes: number | null }>) =>
  entries.reduce((total, entry) => total + (entry.bytes ?? 0), 0);

export function storageBytesByTone({
  usage,
  placedWorktrees,
  focus,
  runningPaths,
}: {
  readonly usage: ServerStorageUsage;
  readonly placedWorktrees: ReadonlyArray<ServerStorageWorktree>;
  readonly focus: StorageFocus | null;
  readonly runningPaths: ReadonlySet<string>;
}): ReadonlyMap<StorageRingTone, number> {
  const bytes = new Map<StorageRingTone, number>();
  const add = (tone: StorageRingTone, amount: number) =>
    bytes.set(tone, (bytes.get(tone) ?? 0) + amount);
  for (const worktree of worktreesInFocus(usage.worktrees, focus)) {
    add(storageTone(worktree, runningPaths), worktree.bytes ?? 0);
  }
  if (focus === null || focus.kind === "files") {
    add("files", sumBytes(storageFileCategories(usage.categories)));
  }
  const current = new Set(usage.worktrees.map((worktree) => worktree.path));
  add(
    "freed",
    sumBytes(worktreesInFocus(placedWorktrees, focus).filter(({ path }) => !current.has(path))),
  );
  return bytes;
}

interface BubbleState {
  readonly tone: StorageTone;
  readonly tones: ReadonlySet<StorageTone>;
  readonly radius: number;
  readonly bytes: number;
  readonly amount: string;
  readonly size: string;
  readonly remaining: ReadonlyArray<ServerStorageWorktree>;
  readonly runningCount: number;
  readonly measuring: boolean;
  readonly deleting: boolean;
}

function bubbleState(input: {
  readonly bubble: StorageGraphBubble;
  readonly current: ReadonlyMap<string, ServerStorageWorktree>;
  readonly runningPaths: ReadonlySet<string>;
  readonly unit: StorageUnit;
  readonly scanning: boolean;
  readonly deletingPath: string | null;
}): BubbleState {
  const { bubble, current, unit, deletingPath, runningPaths } = input;
  const remaining = bubble.worktrees.flatMap((worktree) => current.get(worktree.path) ?? []);
  const measured = remaining.some((worktree) => worktree.bytes !== null);
  const bytes = sumBytes(remaining);
  const single = bubble.worktrees.length === 1 ? remaining[0] : undefined;
  return {
    remaining,
    tone: single ? storageTone(single, runningPaths) : bubble.tone,
    tones: new Set(remaining.map((worktree) => storageTone(worktree, runningPaths))),
    radius:
      bytes > 0 && bytes < bubble.bytes
        ? Math.max(Math.min(21, bubble.radius), bubble.radius * Math.sqrt(bytes / bubble.bytes))
        : bubble.radius,
    bytes,
    amount: !measured
      ? "–"
      : !bubble.labelled && isTraceInStorageUnit(bytes, unit)
        ? ""
        : formatInStorageUnit(bytes, unit),
    size: measured ? formatBytes(bytes) : "–",
    runningCount: remaining.filter(({ path }) => runningPaths.has(path)).length,
    measuring: input.scanning && !measured,
    deleting: deletingPath !== null && remaining.some(({ path }) => path === deletingPath),
  };
}

function GroupBubble({
  bubble,
  state,
  dimmed,
  onOpen,
}: {
  readonly bubble: StorageGraphBubble;
  readonly state: BubbleState;
  readonly dimmed: boolean;
  readonly onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { tone, radius, remaining } = state;
  const name = groupName(t, tone, remaining.length);
  const freed = remaining.length === 0;
  return (
    <GraphBubble
      grouped
      placement={bubble}
      radius={radius}
      tone={tone}
      name={freed ? null : bubble.labelled ? name : `${name} · ${state.size}`}
      status={
        freed
          ? t("settings:storage_freedLabel")
          : tone === "running"
            ? t("settings:storage_runningCount", { count: state.runningCount })
            : null
      }
      labelled={bubble.labelled}
      pulsing={tone === "running" || state.deleting}
      dimmed={dimmed}
    >
      {freed ? null : (
        <BubbleButton
          tone={tone}
          radius={radius}
          className="cursor-zoom-in"
          aria-label={t("settings:storage_zoomIn", { name, size: state.size })}
          onClick={onOpen}
        >
          <span className={cn(state.measuring && "motion-safe:animate-pulse")}>{state.amount}</span>
        </BubbleButton>
      )}
    </GraphBubble>
  );
}

function WorktreeBubble({
  bubble,
  state,
  dimmed,
  chat,
  chatTitle,
  describeChats,
  disabled,
  onDelete,
}: {
  readonly bubble: StorageGraphBubble;
  readonly state: BubbleState;
  readonly dimmed: boolean;
  readonly chat: LiveStorageChat | null;
  readonly chatTitle: string | null;
  readonly describeChats: (worktree: ServerStorageWorktree) => string | null;
  readonly disabled: boolean;
  readonly onDelete: (worktree: ServerStorageWorktree) => void;
}) {
  const { t } = useTranslation();
  const { tone, radius } = state;
  const worktree = state.remaining[0];
  if (!worktree) {
    return (
      <GraphBubble
        placement={bubble}
        radius={radius}
        tone={tone}
        name={null}
        status={t("settings:storage_freedLabel")}
        labelled={bubble.labelled}
        dimmed={dimmed}
      >
        {null}
      </GraphBubble>
    );
  }
  const title = chat?.title ?? chatTitle;
  const status = (): ReactNode => {
    if (state.deleting) return t("settings:storage_deletingLabel");
    return chat === null ? null : <LiveChatStatus chat={chat} />;
  };
  return (
    <GraphBubble
      placement={bubble}
      radius={radius}
      tone={tone}
      name={
        bubble.labelled ? (title ?? worktree.name) : `${title ?? worktree.name} · ${state.size}`
      }
      status={status()}
      labelled={bubble.labelled}
      pulsing={tone === "running" || state.deleting}
      dimmed={dimmed}
    >
      <StorageWorktreeCard
        worktree={worktree}
        describeChats={describeChats}
        disabled={disabled}
        onDelete={() => onDelete(worktree)}
        trigger={
          <BubbleButton
            tone={tone}
            radius={radius}
            aria-label={[
              worktreeFullName(worktree),
              title,
              state.size,
              chat === null
                ? t(worktreeStatusPresentation(worktree).label)
                : t(THREAD_STATUS_LABEL_KEYS[chat.status]),
            ]
              .filter(Boolean)
              .join(", ")}
          >
            <span className={cn(state.measuring && "motion-safe:animate-pulse")}>
              {state.amount}
            </span>
          </BubbleButton>
        }
      />
    </GraphBubble>
  );
}

export function StorageWorktreeScene({
  layout,
  focus,
  usage,
  placedWorktrees,
  liveChats,
  chatTitles,
  describeChats,
  busy,
  highlight,
  focusOnMount,
  onDelete,
  onZoomIn,
  onBack,
}: StorageSceneProps & {
  readonly layout: StorageGraphLayout;
  readonly focus: Exclude<StorageFocus, { kind: "files" }> | null;
}) {
  const { t } = useTranslation();
  const cleanup = usage.cleanup?.target === "worktrees" ? usage.cleanup : null;
  const runningPaths = new Set(liveChats.keys());
  const worktrees = worktreesInFocus(usage.worktrees, focus);
  const current = new Map(worktrees.map((worktree) => [worktree.path, worktree]));
  const totalBytes = sumBytes(focus === null ? usage.categories : worktrees);
  const unit = storageUnit(totalBytes);
  const bytesByTone = storageBytesByTone({ usage, placedWorktrees, focus, runningPaths });
  const findingSizes = usage.scan !== null && worktrees.some(({ bytes }) => bytes === null);

  const hubById = new Map(layout.hubs.map((hub) => [hub.id, hub]));
  const bubbles = layout.bubbles.map((bubble) => {
    const hub = bubble.hubId === null ? undefined : hubById.get(bubble.hubId);
    const state = bubbleState({
      bubble,
      current,
      runningPaths,
      unit,
      scanning: usage.scan !== null,
      deletingPath: cleanup?.currentPath ?? null,
    });
    return {
      bubble,
      hub,
      anchor: hub ?? layout.core,
      state,
      dimmed: highlight !== null && !state.tones.has(highlight),
    };
  });
  const inHub = (hub: StorageGraphHub) => bubbles.filter(({ bubble }) => bubble.hubId === hub.id);
  const hubs = layout.hubs.map((hub) => {
    const inside = inHub(hub);
    return {
      hub,
      bytes: inside.reduce((total, { state }) => total + state.bytes, 0),
      live: inside.some(({ state }) => state.tone === "running"),
      dimmed: inside.every(({ dimmed }) => dimmed),
    };
  });
  const liveHubs = hubs.filter(({ live, dimmed }) => live && !dimmed);
  const liveBubbles = bubbles.filter(({ state, dimmed }) => state.tone === "running" && !dimmed);

  const coreAction = (): GraphCoreAction | null => {
    if (focus !== null) return { kind: "back", label: t("common:app_back"), run: onBack };
    if (!bytesByTone.get("files")) return null;
    return {
      kind: "open",
      label: t("settings:storage_openOtherFiles"),
      run: () => onZoomIn([{ focus: { kind: "files", id: "files" }, origin: layout.core }]),
    };
  };
  const caption = () => {
    if (cleanup?.running) {
      return t("settings:storage_freedSoFar", { size: formatBytes(bytesByTone.get("freed") ?? 0) });
    }
    if (focus !== null) {
      return `${unit} · ${t("settings:storage_worktreesWithCount", { count: worktrees.length })}`;
    }
    return usage.freeBytes === null
      ? unit
      : t("settings:storage_unitWithFree", { unit, free: formatBytes(usage.freeBytes) });
  };

  return (
    <>
      <svg aria-hidden className="absolute inset-0 size-full fill-none">
        {hubs.map(({ hub, live, dimmed }) => (
          <GraphLink key={hub.id} from={layout.core} to={hub} live={live} dimmed={dimmed} />
        ))}
        {bubbles.map(({ bubble, anchor, state, dimmed }) =>
          state.remaining.length === 0 || (layout.packed && state.tone !== "running") ? null : (
            <GraphLink
              key={bubble.id}
              from={anchor}
              to={bubble}
              live={state.tone === "running"}
              dimmed={dimmed}
            />
          ),
        )}
      </svg>
      <div aria-hidden>
        {liveHubs.map(({ hub }, index) => (
          <GraphPacket key={hub.id} from={layout.core} to={hub} delayMs={index * 350} />
        ))}
        {liveBubbles.map(({ bubble, anchor }, index) => (
          <GraphPacket key={bubble.id} from={anchor} to={bubble} delayMs={900 + index * 350} />
        ))}
      </div>
      <GraphCore
        core={layout.core}
        ticks={storageRingTicks(bytesByTone, RING_TICKS)}
        scanProgress={
          usage.scan === null ? null : usage.scan.completed / Math.max(1, usage.scan.total)
        }
        heading={
          focus !== null
            ? storageFocusName(t, focus, usage.worktrees)
            : findingSizes
              ? t("settings:storage_foundSoFar")
              : "Synara"
        }
        amount={formatInStorageUnit(totalBytes, unit)}
        caption={caption()}
        highlight={highlight}
        action={coreAction()}
        focusOnMount={focusOnMount}
      />
      {hubs.map(({ hub, bytes, dimmed }) => (
        <GraphHub
          key={hub.id}
          hub={hub}
          name={projectsName(t, hub.projects)}
          bytes={bytes}
          dimmed={dimmed}
          onOpen={() => onZoomIn([projectStep(hub)])}
        />
      ))}
      {bubbles.map(({ bubble, hub, state, dimmed }) =>
        bubble.worktrees.length > 1 ? (
          <GroupBubble
            key={bubble.id}
            bubble={bubble}
            state={state}
            dimmed={dimmed}
            onOpen={() =>
              onZoomIn(hub ? [projectStep(hub), groupStep(bubble)] : [groupStep(bubble)])
            }
          />
        ) : (
          <WorktreeBubble
            key={bubble.id}
            bubble={bubble}
            state={state}
            dimmed={dimmed}
            chat={liveChats.get(bubble.id) ?? null}
            chatTitle={chatTitles.get(bubble.id) ?? null}
            describeChats={describeChats}
            disabled={busy}
            onDelete={onDelete}
          />
        ),
      )}
    </>
  );
}

export function StorageFocusedScene(
  props: StorageSceneProps & { readonly focus: Exclude<StorageFocus, { kind: "files" }> },
) {
  const { placedWorktrees, focus, width, liveChats } = props;
  const runningKey = [...liveChats.keys()].toSorted().join("\n");
  const layout = useMemo(
    () =>
      layoutFocusedStorage(
        {
          worktrees: worktreesInFocus(placedWorktrees, focus),
          runningPaths: new Set(runningKey.split("\n")),
          width,
          height: STORAGE_GRAPH_HEIGHT,
        },
        focus,
      ),
    [placedWorktrees, focus, runningKey, width],
  );
  return layout === null ? null : <StorageWorktreeScene {...props} layout={layout} />;
}

export function StorageFilesScene({
  usage,
  width,
  busy,
  focusOnMount,
  onDeleteLogs,
  onBack,
}: StorageSceneProps) {
  const { t } = useTranslation();
  const categories = storageFileCategories(usage.categories);
  const layout = layoutStorageCategories(
    { width, height: STORAGE_GRAPH_HEIGHT, zoomed: true },
    categories,
  );
  if (layout === null) return null;
  const totalBytes = sumBytes(categories);
  const unit = storageUnit(totalBytes);
  return (
    <>
      <svg aria-hidden className="absolute inset-0 size-full fill-none">
        {layout.bubbles.map((bubble) => (
          <GraphLink key={bubble.id} from={layout.core} to={bubble} live={false} dimmed={false} />
        ))}
      </svg>
      <GraphCore
        core={layout.core}
        ticks={storageRingTicks(new Map([["idle", totalBytes]]), RING_TICKS)}
        scanProgress={null}
        heading={t("settings:storage_otherFiles")}
        amount={formatInStorageUnit(totalBytes, unit)}
        caption={unit}
        highlight={null}
        action={{ kind: "back", label: t("common:app_back"), run: onBack }}
        focusOnMount={focusOnMount}
      />
      {layout.bubbles.map((bubble) => {
        const name = t(STORAGE_CATEGORY_LABEL[bubble.id]);
        return (
          <GraphBubble
            key={bubble.id}
            labelled
            placement={bubble}
            radius={bubble.radius}
            tone="idle"
            name={name}
            status={null}
          >
            <StorageCategoryCard
              category={bubble}
              removableLogBytes={usage.removableLogBytes}
              disabled={busy}
              onDeleteLogs={onDeleteLogs}
              trigger={
                <BubbleButton
                  tone="idle"
                  radius={bubble.radius}
                  aria-label={`${name}, ${formatBytes(bubble.bytes)}`}
                >
                  {formatInStorageUnit(bubble.bytes, unit)}
                </BubbleButton>
              }
            />
          </GraphBubble>
        );
      })}
    </>
  );
}
