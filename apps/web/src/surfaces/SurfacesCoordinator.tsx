// FILE: SurfacesCoordinator.tsx
// Purpose: Keeps one desktop window per saved surface and draws each one's page into it through a
//          portal (see detachedWindow.ts): the windows come back after a relaunch or a reload,
//          and a window the user closes takes its surface with it. Each window has a header with
//          its title, a switcher, zoom, collapse, an above-other-apps pin, open in the main window
//          and close.
// Layer: Web app shell (desktop only)
// Exports: SurfacesCoordinator

import { surfaceFrameName, SURFACE_COLLAPSED_HEIGHT } from "@synara/shared/surfaces";
import type { ResolvedKeybindingsConfig } from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
  useRouter,
} from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useAppSettings } from "~/appSettings";
import { useTranslation } from "~/i18n";
import { HostWindowContext } from "~/lib/hostWindow";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { resolveShortcutCommand } from "~/keybindings";
import { ChevronDownIcon, EllipsisIcon, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { routeTree } from "~/routeTree.gen";
import { useStore } from "~/store";
import { useMatesStore } from "~/mates/matesStore";
import { mateById, orderedMates } from "~/mates/matesState.logic";
import { INBOX_ON, MATES_ON } from "~/betaFeatures";

import { PickerPanelShell } from "~/components/chat/PickerPanelShell";
import {
  PICKER_PANEL_GROUP_LABEL_CLASS_NAME,
  PICKER_PANEL_PLAIN_SEARCH_INPUT_CLASS_NAME,
  PICKER_PANEL_ROW_GEOMETRY_CLASS_NAME,
  PICKER_PANEL_ROW_SELECTED_CLASS_NAME,
} from "~/components/chat/pickerPanelStyles";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSeparator,
  ComboboxTrigger,
} from "~/components/ui/combobox";
import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { IconButton } from "~/components/ui/icon-button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "~/components/ui/menu";
import { PortalContainerContext } from "~/components/ui/portalContainer";

import { openDetachedWindow, type DetachedWindow } from "./detachedWindow";
import "./surfaces.css";
import { popOutSurface, useSurfaceStore } from "./surfaceStore";
import {
  stepSurfaceZoom,
  surfaceWindowFeatures,
  type Surface,
  surfaceContentForLocation,
  surfacePath,
  type SurfaceContent,
} from "./surfaces.logic";

type SurfacesBridge = NonNullable<NonNullable<typeof window.desktopBridge>["surfaces"]>;

const NO_KEYBINDINGS: ResolvedKeybindingsConfig = [];
const RECENT_CHATS = 12;
const SEARCH_RESULTS = 40;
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

  // One window per surface: open the missing ones, close the ones whose surface is gone. Windows
  // are opened and closed here, never by an effect cleanup that may re-run. The desktop app opens
  // only surfaces registered first, with their saved pin.
  const opening = useRef(new Set<string>());
  const [generation, setGeneration] = useState(0);
  const ids = surfaces.map((surface) => surface.id).join(",");
  useEffect(() => {
    const wanted = new Set(useSurfaceStore.getState().surfaces.map((surface) => surface.id));
    let changed = false;
    for (const [id, view] of live.current) {
      if (wanted.has(id)) continue;
      live.current.delete(id);
      view.close();
      changed = true;
    }
    if (changed) setViews(new Map(live.current));
    for (const surface of useSurfaceStore.getState().surfaces) {
      if (live.current.has(surface.id) || opening.current.has(surface.id)) continue;
      opening.current.add(surface.id);
      void bridge
        .prepare(surface.id, surface.alwaysOnTop)
        .catch(() => false)
        .then((allowed) => {
          opening.current.delete(surface.id);
          const current = useSurfaceStore
            .getState()
            .surfaces.find((entry) => entry.id === surface.id);
          // Refused or closed meanwhile: it stays saved and gets another try on the next launch.
          if (!allowed || !current || live.current.has(surface.id)) return;
          const view = openDetachedWindow({
            name: surfaceFrameName(surface.id, Date.now().toString(36)),
            title: "Synara",
            features: surfaceWindowFeatures(current.bounds),
          });
          if (!view) return;
          live.current.set(surface.id, view);
          setViews(new Map(live.current));
        });
    }
  }, [bridge, ids, generation]);

  // The desktop app reports windows that went away while the app stays: closed by the user (the
  // surface goes too) or lost to a reload (it opens again). Quitting never reports one.
  useEffect(
    () =>
      bridge.onWindowGone((id, how) => {
        if (!live.current.delete(id)) return;
        setViews(new Map(live.current));
        if (how === "closed") useSurfaceStore.getState().close(id);
        else setGeneration((value) => value + 1);
      }),
    [bridge],
  );

  const router = useRouter();
  // The Pop out shortcut (⌥⇧⌘O by default) shows the page the main window is on. It listens on the
  // main window only: inside a surface the same keys do nothing.
  const keybindings =
    useQuery({ ...serverConfigQueryOptions(), select: (config) => config.keybindings }).data ??
    NO_KEYBINDINGS;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: { terminalFocus: isTerminalFocused() },
      });
      if (command !== "view.popOut") return;
      const { pathname, searchStr, href } = router.state.location;
      const content = surfaceContentForLocation(pathname, searchStr);
      // A draft has no saved chat yet for the window to show.
      if (
        content?.kind === "thread" &&
        !(content.threadId in useStore.getState().sidebarThreadSummaryById)
      ) {
        return;
      }
      event.preventDefault();
      popOutSurface(href);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keybindings, router]);

  // A popped page that opens something (a chat from Tasks, say) moves the main window: bring it
  // forward, or the click looks like it did nothing.
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", () => {
        const fromSurface = [...live.current.values()].some(
          (view) => !view.window.closed && view.window.document.hasFocus(),
        );
        if (fromSurface) void bridge.showMain().catch(() => undefined);
      }),
    [bridge, router],
  );

  // Leaving the app's tree (a reload) takes the windows with it; the saved list brings them back.
  useEffect(
    () => () => {
      for (const view of live.current.values()) view.close();
      live.current.clear();
    },
    [],
  );

  // Bring a surface forward once per request: its window may open a moment after the request.
  const focused = useRef<number | null>(null);
  useEffect(() => {
    if (!focusRequest || focused.current === focusRequest.at) return;
    const view = views.get(focusRequest.id);
    if (!view) return;
    focused.current = focusRequest.at;
    view.window.focus();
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
      <HostWindowContext.Provider value={view.window}>
        <PortalContainerContext.Provider value={view.window.document.body}>
          <SurfaceFrame surface={surface} view={view} bridge={bridge} />
        </PortalContainerContext.Provider>
      </HostWindowContext.Provider>,
      view.root,
      surface.id,
    );
  });
}

/** Splits a router href ("/mates?mate=m1") into its path and search. */
function splitHref(href: string): { readonly pathname: string; readonly search: string } {
  const index = href.indexOf("?");
  return index === -1
    ? { pathname: href, search: "" }
    : { pathname: href.slice(0, index), search: href.slice(index) };
}

/** A page's name for the header: the chat, mate or project when it is one, else its route. */
function useSurfaceTitle(path: string): string {
  const { t } = useTranslation();
  const { pathname, search } = splitHref(path);
  const content = surfaceContentForLocation(pathname, search) ?? {
    kind: "page" as const,
    name: pathname.split("/").find(Boolean) ?? "",
  };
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
    case "page":
      return content.name
        ? content.name.charAt(0).toUpperCase() + content.name.slice(1).replace(/-/g, " ")
        : t("common:surface_home");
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
  const title = useSurfaceTitle(surface.path);
  // The same routes and pages as the main window, on a router of its own: navigating inside a
  // pop-out stays in it, and the saved path follows along.
  const mainRouter = useRouter();
  const queryClient = useQueryClient();
  const [surfaceRouter] = useState(() =>
    createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: [surface.path] }),
      defaultPreload: "intent",
      context: { queryClient },
    }),
  );
  useEffect(
    () =>
      surfaceRouter.subscribe("onResolved", ({ toLocation }) => {
        const path = toLocation.href;
        if (
          useSurfaceStore.getState().surfaces.find((entry) => entry.id === surface.id)?.path !==
          path
        ) {
          useSurfaceStore.getState().update(surface.id, { path });
        }
      }),
    [surface.id, surfaceRouter],
  );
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
  useEffect(() => {
    const child = view.window;
    const height = surface.collapsed ? SURFACE_COLLAPSED_HEIGHT : expandedHeight.current;
    // Through the desktop app: a page's own resizeTo stops at Chromium's 100 px floor.
    if (height !== undefined && child.outerHeight !== height) {
      void bridge.setHeight(surface.id, height).catch(() => undefined);
    }
  }, [bridge, surface.collapsed, surface.id, view]);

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
    mainRouter.history.push(surface.path);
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
          currentPath={surface.path}
          open={switching}
          onOpenChange={setSwitching}
          onPick={(path) => surfaceRouter.history.push(path)}
        />
        <div className="flex-1" />
        <Menu modal={false}>
          <MenuTrigger
            render={
              <IconButton
                variant="ghost"
                size="icon-xs"
                label={t("common:surface_more")}
                title={t("common:surface_more")}
                className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <EllipsisIcon className="size-3.5" />
              </IconButton>
            }
          />
          <ComposerPickerMenuPopup align="end" side="bottom" sideOffset={6} className="w-60">
            <MenuItem
              closeOnClick={false}
              onClick={() => update(surface.id, { zoom: stepSurfaceZoom(surface.zoom, 1) })}
            >
              <span className="flex-1">{t("common:surface_zoomIn")}</span>
              <MenuShortcut>⌘=</MenuShortcut>
            </MenuItem>
            <MenuItem
              closeOnClick={false}
              onClick={() => update(surface.id, { zoom: stepSurfaceZoom(surface.zoom, -1) })}
            >
              <span className="flex-1">{t("common:surface_zoomOut")}</span>
              <MenuShortcut>⌘−</MenuShortcut>
            </MenuItem>
            <MenuItem
              onClick={() => update(surface.id, { zoom: stepSurfaceZoom(surface.zoom, 0) })}
            >
              <span className="flex-1">{t("common:surface_zoomReset", { zoom: zoomLabel })}</span>
              <MenuShortcut>⌘0</MenuShortcut>
            </MenuItem>
            <MenuSeparator />
            <MenuCheckboxItem
              checked={surface.alwaysOnTop}
              onCheckedChange={(checked) => update(surface.id, { alwaysOnTop: checked })}
            >
              {t("common:surface_pin")}
            </MenuCheckboxItem>
            <MenuItem onClick={() => update(surface.id, { collapsed: !surface.collapsed })}>
              {t(surface.collapsed ? "common:surface_expand" : "common:surface_collapse")}
            </MenuItem>
            <MenuItem onClick={openInMain}>{t("common:surface_openInMain")}</MenuItem>
          </ComposerPickerMenuPopup>
        </Menu>
        <HeaderButton label={t("common:surface_close")} onClick={() => close(surface.id)}>
          <XIcon className="size-3.5" />
        </HeaderButton>
      </header>
      {/* Collapsed keeps the page mounted, so a chat stays live while it is a strip. */}
      <div
        data-surface-body
        className="min-h-0 flex-1 overflow-hidden"
        hidden={surface.collapsed}
        style={{ zoom: surface.zoom }}
      >
        <RouterProvider router={surfaceRouter} />
      </div>
    </div>
  );
}

function HeaderButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <IconButton
      variant="ghost"
      size="icon-xs"
      label={label}
      title={label}
      className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
      onClick={onClick}
    >
      {children}
    </IconButton>
  );
}

interface SwitcherOption {
  readonly key: string;
  readonly label: string;
}

interface SwitcherGroup {
  readonly key: string;
  readonly label: string;
  readonly options: readonly SwitcherOption[];
}

/** The title is the switcher: type to find any chat, project or page (also ⌘K). */
function SurfaceSwitcher({
  title,
  currentPath,
  open,
  onOpenChange,
  onPick,
}: {
  readonly title: string;
  readonly currentPath: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (path: string) => void;
}) {
  const { t } = useTranslation();
  const summaries = useStore((store) => store.sidebarThreadSummaryById);
  const projects = useStore((store) => store.projects);
  const [query, setQuery] = useState("");
  const groups = useMemo<readonly SwitcherGroup[]>(() => {
    const needle = query.trim().toLocaleLowerCase();
    const matches = (label: string) => !needle || label.toLocaleLowerCase().includes(needle);
    // Keys are the pages' paths, so picking one is navigating there.
    const page = (content: SurfaceContent, label: string): SwitcherOption => ({
      key: surfacePath(content),
      label,
    });
    const pages: SwitcherOption[] = [
      ...(MATES_ON ? [page({ kind: "mates", mateId: null }, t("common:surface_mates"))] : []),
      ...(INBOX_ON ? [page({ kind: "inbox" }, t("common:surface_inbox"))] : []),
      page({ kind: "tasks" }, t("common:surface_tasks")),
    ];
    const codeProjects: SwitcherOption[] = projects
      .filter((project) => project.kind === "project" && matches(project.name))
      .slice(0, needle ? SEARCH_RESULTS : SWITCHER_PROJECTS)
      .map((project) => page({ kind: "project", projectId: project.id }, project.name));
    // Recent chats when idle; any chat that matches once the user types.
    const chats: SwitcherOption[] = Object.values(summaries)
      .filter((thread) => !thread.archivedAt && !thread.parentThreadId && matches(thread.title))
      .toSorted((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
      .slice(0, needle ? SEARCH_RESULTS : RECENT_CHATS)
      .map((thread) => page({ kind: "thread", threadId: thread.id }, thread.title));
    return [
      {
        key: "pages",
        label: t("common:surface_pages"),
        options: pages.filter((page) => matches(page.label)),
      },
      { key: "projects", label: t("common:surface_projects"), options: codeProjects },
      {
        key: "chats",
        label: needle ? t("common:surface_chats") : t("common:surface_recentChats"),
        options: chats,
      },
    ].filter((group) => group.options.length > 0);
  }, [projects, query, summaries, t]);
  const options = groups.flatMap((group) => group.options);
  const currentKey = currentPath;
  return (
    <Combobox
      items={options.map((option) => option.key)}
      filteredItems={options.map((option) => option.key)}
      autoHighlight
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setQuery("");
      }}
      onValueChange={(key: string | null) => {
        if (key) onPick(key);
        onOpenChange(false);
        setQuery("");
      }}
    >
      <ComboboxTrigger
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
      <ComboboxPopup align="start" side="bottom" className="w-80 p-0">
        <PickerPanelShell
          variant="plain"
          widthClassName="w-full"
          searchInput={
            <ComboboxInput
              inputClassName={PICKER_PANEL_PLAIN_SEARCH_INPUT_CLASS_NAME}
              placeholder={t("common:surface_search")}
              aria-label={t("common:surface_search")}
              showTrigger={false}
              size="sm"
              unstyled
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          }
        >
          <ComboboxEmpty>{t("common:surface_noMatches")}</ComboboxEmpty>
          <ComboboxList className="max-h-80">
            {groups.map((group, groupIndex) => {
              const before = groups
                .slice(0, groupIndex)
                .reduce((count, previous) => count + previous.options.length, 0);
              return (
                <Fragment key={group.key}>
                  {groupIndex > 0 ? <ComboboxSeparator /> : null}
                  <ComboboxGroup>
                    <ComboboxGroupLabel className={PICKER_PANEL_GROUP_LABEL_CLASS_NAME}>
                      {group.label}
                    </ComboboxGroupLabel>
                    {group.options.map((option, index) => (
                      <ComboboxItem
                        key={option.key}
                        index={before + index}
                        value={option.key}
                        hideIndicator={option.key !== currentKey}
                        className={cn(
                          PICKER_PANEL_ROW_GEOMETRY_CLASS_NAME,
                          option.key === currentKey && PICKER_PANEL_ROW_SELECTED_CLASS_NAME,
                        )}
                      >
                        <span className="min-w-0 truncate">{option.label}</span>
                      </ComboboxItem>
                    ))}
                  </ComboboxGroup>
                </Fragment>
              );
            })}
          </ComboboxList>
        </PickerPanelShell>
      </ComboboxPopup>
    </Combobox>
  );
}
