// FILE: SurfacesCoordinator.tsx
// Purpose: Keeps one desktop window per saved surface and draws each one's page into it through a
//          portal (see detachedWindow.ts): the windows come back after a relaunch or a reload,
//          and a window the user closes takes its surface with it. Each window has a header with
//          its title, a switcher, zoom, collapse, an above-other-apps pin, open in the main window
//          and close.
// Layer: Web app shell (desktop only)
// Exports: SurfacesCoordinator

import { surfaceFrameName, SURFACE_COLLAPSED_HEIGHT } from "@synara/shared/surfaces";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useAppSettings } from "~/appSettings";
import { useTranslation } from "~/i18n";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  MinusIcon,
  PinIcon,
  PlusIcon,
  XIcon,
} from "~/lib/icons";
import { cn } from "~/lib/utils";
import { useStore } from "~/store";
import { useMatesStore } from "~/mates/matesStore";
import { mateById, orderedMates } from "~/mates/matesState.logic";
import { INBOX_ON, MATES_ON } from "~/betaFeatures";

import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { IconButton } from "~/components/ui/icon-button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { PortalContainerContext } from "~/components/ui/portalContainer";

import { openDetachedWindow, type DetachedWindow } from "./detachedWindow";
import { SurfaceContentView } from "./SurfaceContentView";
import { useSurfaceStore } from "./surfaceStore";
import {
  stepSurfaceZoom,
  surfaceWindowFeatures,
  type Surface,
  type SurfaceContent,
} from "./surfaces.logic";

type SurfacesBridge = NonNullable<NonNullable<typeof window.desktopBridge>["surfaces"]>;

/** How long after its window closes a surface waits to see whether the whole app is leaving. */
const CLOSED_WINDOW_GRACE_MS = 300;
const RECENT_CHATS = 10;
const SWITCHER_PROJECTS = 8;

export function SurfacesCoordinator() {
  const bridge = window.desktopBridge?.surfaces;
  const { settings } = useAppSettings();
  if (!bridge || readExecutionContext()?.remote || !settings.popOutWindows) return null;
  return <LocalSurfaces bridge={bridge} />;
}

function LocalSurfaces({ bridge }: { readonly bridge: SurfacesBridge }) {
  const surfaces = useSurfaceStore((store) => store.surfaces);
  const focusRequest = useSurfaceStore((store) => store.focusRequest);
  const live = useRef(new Map<string, DetachedWindow>());
  const [views, setViews] = useState<ReadonlyMap<string, DetachedWindow>>(new Map());
  const leaving = useRef(false);

  useEffect(() => {
    const onLeave = () => {
      leaving.current = true;
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);

  // One window per surface: open the missing ones, close the ones whose surface is gone. Windows
  // are opened and closed here, never by an effect cleanup that may re-run.
  const ids = surfaces.map((surface) => surface.id).join(",");
  useEffect(() => {
    const store = useSurfaceStore.getState();
    const wanted = new Set(store.surfaces.map((surface) => surface.id));
    let changed = false;
    for (const [id, view] of live.current) {
      if (wanted.has(id)) continue;
      live.current.delete(id);
      view.close();
      changed = true;
    }
    for (const surface of store.surfaces) {
      if (live.current.has(surface.id)) continue;
      const view = openDetachedWindow({
        name: surfaceFrameName(surface.id),
        title: "Synara",
        features: surfaceWindowFeatures(surface.bounds),
      });
      if (!view) {
        store.close(surface.id);
        continue;
      }
      // Closed from outside (⌘W, the window menu): the surface goes too, unless the whole app is
      // leaving, when it must come back on the next launch.
      view.window.addEventListener("pagehide", () => {
        window.setTimeout(() => {
          if (leaving.current || live.current.get(surface.id) !== view) return;
          live.current.delete(surface.id);
          setViews(new Map(live.current));
          useSurfaceStore.getState().close(surface.id);
        }, CLOSED_WINDOW_GRACE_MS);
      });
      live.current.set(surface.id, view);
      changed = true;
    }
    if (changed) setViews(new Map(live.current));
  }, [ids]);

  // Leaving the app's tree (a reload) takes the windows with it; the saved list brings them back.
  useEffect(
    () => () => {
      for (const view of live.current.values()) view.close();
      live.current.clear();
    },
    [],
  );

  useEffect(() => {
    if (focusRequest) live.current.get(focusRequest.id)?.window.focus();
  }, [focusRequest, views]);

  useEffect(
    () =>
      bridge.onZoomShortcut((id, action) => {
        const surface = useSurfaceStore.getState().surfaces.find((entry) => entry.id === id);
        if (!surface) return;
        const direction = action === "zoomIn" ? 1 : action === "zoomOut" ? -1 : 0;
        useSurfaceStore.getState().update(id, { zoom: stepSurfaceZoom(surface.zoom, direction) });
      }),
    [bridge],
  );

  return surfaces.map((surface) => {
    const view = views.get(surface.id);
    if (!view) return null;
    return createPortal(
      <PortalContainerContext.Provider value={view.window.document.body}>
        <SurfaceFrame surface={surface} view={view} bridge={bridge} />
      </PortalContainerContext.Provider>,
      view.root,
      surface.id,
    );
  });
}

function useSurfaceTitle(content: SurfaceContent): string {
  const { t } = useTranslation();
  const threadTitle = useStore((store) =>
    content.kind === "thread"
      ? store.sidebarThreadSummaryById[
          content.threadId as keyof typeof store.sidebarThreadSummaryById
        ]?.title
      : undefined,
  );
  const projectName = useStore((store) =>
    content.kind === "project"
      ? store.projects.find((project) => project.id === content.projectId)?.name
      : undefined,
  );
  const mateName = useMatesStore((store) =>
    content.kind === "mates"
      ? (content.mateId === null
          ? orderedMates(store.data.mates).main
          : mateById(store.data, content.mateId)
        )?.name
      : undefined,
  );
  switch (content.kind) {
    case "thread":
      return threadTitle ?? t("common:surface_chat");
    case "mates":
      return mateName ?? t("common:surface_mates");
    case "inbox":
      return t("common:surface_inbox");
    case "tasks":
      return t("common:surface_tasks");
    case "project":
      return projectName ?? t("common:surface_project");
  }
}

/** Keeps the saved bounds in step with the window: moves have no event, so they are polled. */
function useTrackBounds(surfaceId: string, view: DetachedWindow) {
  useEffect(() => {
    const child = view.window;
    const read = () => {
      const surface = useSurfaceStore.getState().surfaces.find((entry) => entry.id === surfaceId);
      if (!surface || child.closed) return;
      const previous = surface.bounds;
      // A collapsed window (or one still growing back) keeps its expanded height.
      const height =
        surface.collapsed || child.outerHeight <= SURFACE_COLLAPSED_HEIGHT + 8
          ? (previous?.height ?? child.outerHeight)
          : child.outerHeight;
      const next = { x: child.screenX, y: child.screenY, width: child.outerWidth, height };
      if (
        previous &&
        previous.x === next.x &&
        previous.y === next.y &&
        previous.width === next.width &&
        previous.height === next.height
      ) {
        return;
      }
      useSurfaceStore.getState().update(surfaceId, { bounds: next });
    };
    read();
    const timer = child.setInterval(read, 1000);
    child.addEventListener("resize", read);
    return () => {
      child.clearInterval(timer);
      child.removeEventListener("resize", read);
    };
  }, [surfaceId, view]);
}

function SurfaceFrame({
  surface,
  view,
  bridge,
}: {
  readonly surface: Surface;
  readonly view: DetachedWindow;
  readonly bridge: SurfacesBridge;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const title = useSurfaceTitle(surface.content);
  const update = useSurfaceStore((store) => store.update);
  const close = useSurfaceStore((store) => store.close);
  const [switching, setSwitching] = useState(false);
  useTrackBounds(surface.id, view);

  useEffect(() => {
    view.window.document.title = title;
  }, [title, view]);

  useEffect(() => {
    void bridge.setAlwaysOnTop(surface.id, surface.alwaysOnTop).catch(() => undefined);
  }, [bridge, surface.id, surface.alwaysOnTop, view]);

  // Collapsed is the header strip; expanding returns to the saved height.
  // Read once per toggle, not on every saved move.
  const expandedHeight = useRef(surface.bounds?.height);
  expandedHeight.current = surface.bounds?.height;
  useLayoutEffect(() => {
    const child = view.window;
    const height = surface.collapsed ? SURFACE_COLLAPSED_HEIGHT : expandedHeight.current;
    if (height !== undefined && child.outerHeight !== height)
      child.resizeTo(child.outerWidth, height);
  }, [surface.collapsed, view]);

  // ⌘K in a surface picks what it shows. The main window's shortcuts listen on its own document,
  // so keys pressed here never reach them.
  useEffect(() => {
    const doc = view.window.document;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSwitching(true);
      }
    };
    doc.addEventListener("keydown", onKey);
    return () => doc.removeEventListener("keydown", onKey);
  }, [view]);

  const openInMain = () => {
    const content = surface.content;
    switch (content.kind) {
      case "thread":
        void navigate({ to: "/$threadId", params: { threadId: content.threadId } });
        break;
      case "mates":
        void navigate({ to: "/mates", search: content.mateId ? { mate: content.mateId } : {} });
        break;
      case "inbox":
        void navigate({ to: "/inbox" });
        break;
      case "tasks":
        void navigate({ to: "/tasks" });
        break;
      case "project":
        void navigate({ to: "/kanban/$projectId", params: { projectId: content.projectId } });
        break;
    }
    void bridge.showMain().catch(() => undefined);
  };

  const zoomLabel = `${Math.round(surface.zoom * 100)}%`;
  return (
    <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
      <header
        className="drag-region flex shrink-0 items-center gap-1 border-b border-border px-2"
        style={{ height: SURFACE_COLLAPSED_HEIGHT }}
      >
        <SurfaceSwitcher
          title={title}
          current={surface.content}
          open={switching}
          onOpenChange={setSwitching}
          onPick={(content) => update(surface.id, { content })}
        />
        <div className="flex-1" />
        <HeaderButton
          label={t("common:surface_zoomOut")}
          onClick={() => update(surface.id, { zoom: stepSurfaceZoom(surface.zoom, -1) })}
        >
          <MinusIcon className="size-3.5" />
        </HeaderButton>
        <button
          type="button"
          className="min-w-10 rounded-md px-1 text-ui-xs text-muted-foreground tabular-nums hover:text-foreground"
          aria-label={t("common:surface_zoomReset", { zoom: zoomLabel })}
          title={t("common:surface_zoomReset", { zoom: zoomLabel })}
          onClick={() => update(surface.id, { zoom: stepSurfaceZoom(surface.zoom, 0) })}
        >
          {zoomLabel}
        </button>
        <HeaderButton
          label={t("common:surface_zoomIn")}
          onClick={() => update(surface.id, { zoom: stepSurfaceZoom(surface.zoom, 1) })}
        >
          <PlusIcon className="size-3.5" />
        </HeaderButton>
        <HeaderButton
          label={t(surface.alwaysOnTop ? "common:surface_unpin" : "common:surface_pin")}
          pressed={surface.alwaysOnTop}
          onClick={() => update(surface.id, { alwaysOnTop: !surface.alwaysOnTop })}
        >
          <PinIcon
            className={cn("size-3.5", surface.alwaysOnTop ? "text-foreground" : "opacity-50")}
          />
        </HeaderButton>
        <HeaderButton label={t("common:surface_openInMain")} onClick={openInMain}>
          <ArrowUpRightIcon className="size-3.5" />
        </HeaderButton>
        <HeaderButton
          label={t(surface.collapsed ? "common:surface_expand" : "common:surface_collapse")}
          pressed={surface.collapsed}
          onClick={() => update(surface.id, { collapsed: !surface.collapsed })}
        >
          {surface.collapsed ? (
            <ChevronDownIcon className="size-3.5" />
          ) : (
            <ChevronUpIcon className="size-3.5" />
          )}
        </HeaderButton>
        <HeaderButton label={t("common:surface_close")} onClick={() => close(surface.id)}>
          <XIcon className="size-3.5" />
        </HeaderButton>
      </header>
      {/* Collapsed keeps the page mounted, so a chat stays live while it is a strip. */}
      <div
        className="min-h-0 flex-1 overflow-hidden"
        hidden={surface.collapsed}
        style={{ zoom: surface.zoom }}
      >
        <SurfaceContentView
          surfaceId={surface.id}
          content={surface.content}
          onContentChange={(content) => update(surface.id, { content })}
        />
      </div>
    </div>
  );
}

function HeaderButton({
  label,
  pressed,
  onClick,
  children,
}: {
  readonly label: string;
  readonly pressed?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <IconButton
      variant="ghost"
      size="icon-xs"
      label={label}
      title={label}
      aria-pressed={pressed}
      className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
      onClick={onClick}
    >
      {children}
    </IconButton>
  );
}

/** The title is the switcher: any recent chat, project or page. */
function SurfaceSwitcher({
  title,
  current,
  open,
  onOpenChange,
  onPick,
}: {
  readonly title: string;
  readonly current: SurfaceContent;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (content: SurfaceContent) => void;
}) {
  const { t } = useTranslation();
  const summaries = useStore((store) => store.sidebarThreadSummaryById);
  const projects = useStore((store) => store.projects);
  const chats = useMemo(
    () =>
      Object.values(summaries)
        .filter((thread) => !thread.archivedAt && !thread.parentThreadId)
        .toSorted((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
        .slice(0, RECENT_CHATS),
    [summaries],
  );
  const codeProjects = projects
    .filter((project) => project.kind === "project")
    .slice(0, SWITCHER_PROJECTS);
  const pick = (content: SurfaceContent) => {
    onPick(content);
    onOpenChange(false);
  };
  return (
    <Menu modal={false} open={open} onOpenChange={onOpenChange}>
      <MenuTrigger
        render={
          <button
            type="button"
            className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-ui font-medium hover:bg-accent"
            title={t("common:surface_switch")}
          >
            <span className="truncate">{title}</span>
            <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
          </button>
        }
      />
      <ComposerPickerMenuPopup align="start" side="bottom" sideOffset={6} className="w-72 min-w-72">
        <MenuGroup>
          <MenuGroupLabel>{t("common:surface_pages")}</MenuGroupLabel>
          {MATES_ON ? (
            <MenuItem onClick={() => pick({ kind: "mates", mateId: null })}>
              {t("common:surface_mates")}
            </MenuItem>
          ) : null}
          {INBOX_ON ? (
            <MenuItem onClick={() => pick({ kind: "inbox" })}>{t("common:surface_inbox")}</MenuItem>
          ) : null}
          <MenuItem onClick={() => pick({ kind: "tasks" })}>{t("common:surface_tasks")}</MenuItem>
        </MenuGroup>
        {codeProjects.length > 0 ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>{t("common:surface_projects")}</MenuGroupLabel>
              {codeProjects.map((project) => (
                <MenuItem
                  key={project.id}
                  onClick={() => pick({ kind: "project", projectId: project.id })}
                >
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                </MenuItem>
              ))}
            </MenuGroup>
          </>
        ) : null}
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{t("common:surface_recentChats")}</MenuGroupLabel>
          {chats.map((thread) => (
            <MenuItem
              key={thread.id}
              onClick={() => pick({ kind: "thread", threadId: thread.id })}
              aria-current={
                current.kind === "thread" && current.threadId === thread.id ? "true" : undefined
              }
            >
              <span className="min-w-0 flex-1 truncate">{thread.title}</span>
            </MenuItem>
          ))}
        </MenuGroup>
      </ComposerPickerMenuPopup>
    </Menu>
  );
}
