// FILE: AppRail.tsx
// Purpose: The rail layout's fixed icon tab strip (Home, Spaces, route destinations, Settings).
// Layer: App shell component
// Exports: AppRail, AppRailItem, AppRailPortal, AppRailSlotProvider
// Depends on: SidebarIconButton and the shared sidebar row tokens. ThreadSidebar owns the
//             items and their handlers and portals the rail into the slot the route shell
//             places left of the panel, so no handler moves out of ThreadSidebar.

import {
  type ComponentType,
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
} from "react";
import { createPortal } from "react-dom";

import type { RailItemId } from "~/appRail.logic";
import { useEditorRailStore, type EditorRailItem } from "~/editorRailStore";
import { createCentralIconComponent } from "~/lib/central-icons";
import { projectAppearanceKey, type ProjectAppearance } from "~/lib/projectAppearance";
import { cn } from "~/lib/utils";
import {
  SIDEBAR_ROW_ACTIVE_CLASS_NAME,
  SIDEBAR_ROW_FOCUS_CLASS_NAME,
  SIDEBAR_ROW_HOVER_CLASS_NAME,
} from "~/sidebarRowStyles";
import { ProjectSidebarIcon } from "./ProjectSidebarIcon";
import { MatesMarkIcon } from "./mates/MatesMarkIcon";
import type { SidebarActionBadge } from "./Sidebar.logic";
import { SidebarIconButton } from "./SidebarIconButton";
import { TooltipProvider } from "./ui/tooltip";
import { useTranslation } from "~/i18n";

type RailGlyph = ComponentType<{ className?: string }>;
/** The rail uses the filled glyph. The customization menu uses the outline. */
export type AppRailGlyphs = { readonly idle: RailGlyph; readonly active: RailGlyph };

// Glyph components are cached so a shortcut keeps one component identity across renders.
const glyphCache = new Map<string, AppRailGlyphs>();

/** Rail glyphs for a Central icon name (rail items and Space shortcuts). */
export function railCentralGlyphs(name: string): AppRailGlyphs {
  const cacheKey = `central:${name}`;
  const cached = glyphCache.get(cacheKey);
  if (cached) return cached;
  const glyphs = {
    idle: createCentralIconComponent(name),
    active: createCentralIconComponent(name, "fill"),
  };
  glyphCache.set(cacheKey, glyphs);
  return glyphs;
}

/** Rail glyphs for a project shortcut: the same glyph its sidebar row shows. */
export function railProjectGlyphs(
  cwd: string,
  appearance: ProjectAppearance | null,
): AppRailGlyphs {
  const cacheKey = `project:${cwd}:${projectAppearanceKey(appearance)}`;
  const cached = glyphCache.get(cacheKey);
  if (cached) return cached;
  function ProjectRailGlyph({ className }: { className?: string }) {
    return (
      <ProjectSidebarIcon
        cwd={cwd}
        expanded={false}
        appearance={appearance}
        {...(className ? { glyphClassName: className } : {})}
      />
    );
  }
  const glyphs = { idle: ProjectRailGlyph, active: ProjectRailGlyph };
  glyphCache.set(cacheKey, glyphs);
  return glyphs;
}

/** A rail item whose glyph has no solid twin: the same icon at rest and while active. */
const sameGlyphs = (glyph: RailGlyph): AppRailGlyphs => ({ idle: glyph, active: glyph });

const RAIL_ITEM_GLYPH_NAMES: Record<Exclude<RailItemId, "mates">, string> = {
  home: "home-door",
  canvas: "paint-brush",
  inbox: "inbox-empty",
  pullRequests: "pull-request",
  automations: "clock",
  tasks: "checklist",
  spaces: "folders",
  studio: "layout-grid-2",
  kanban: "columns-3-wide",
  settings: "settings-gear-4",
};

export function railItemGlyphs(id: RailItemId): AppRailGlyphs {
  if (id === "mates") return sameGlyphs(MatesMarkIcon);
  return railCentralGlyphs(RAIL_ITEM_GLYPH_NAMES[id]);
}

/** The rail's "more" glyph (Codex's "…"). */
export const RAIL_MORE_GLYPHS = railCentralGlyphs("dot-grid-1x3-horizontal");

export type RailPreviewRow = { id: string; content: ReactNode };

export type AppRailItem = {
  /** A rail item id, or a shortcut key ("space:…" / "project:…"). */
  readonly id: string;
  readonly glyphs: AppRailGlyphs;
  readonly label: string;
  readonly preview?: (() => readonly RailPreviewRow[]) | undefined;
  readonly badge: SidebarActionBadge | null;
  readonly active: boolean;
  readonly onSelect: () => void;
  readonly onMouseEnter?: (() => void) | undefined;
  readonly onFocus?: (() => void) | undefined;
};

type AppRailProps = {
  items: ReadonlyArray<AppRailItem>;
  /** Spaces and projects the user added from the "…" menu, below the fixed items. */
  shortcuts: ReadonlyArray<AppRailItem>;
  /** The "…" menu trigger, after the shortcuts. */
  moreSlot?: ReactNode;
  bottomItems: ReadonlyArray<AppRailItem>;
  /** Rendered above the bottom items (the usage rings, then the Help menu like Codex's rail). */
  bottomSlot?: ReactNode;
  /** Right-click on the rail (offers "Customize"). */
  onContextMenu?: ((event: MouseEvent) => void) | undefined;
};

/** Rail glyph size, shared with controls rendered into the rail slot (the Help menu). */
export const APP_RAIL_GLYPH_CLASS_NAME = "size-6";

/** Rail button box and active/idle tone, shared with controls rendered into the rail slot.
 *  Keep idle destinations legible on both light and dark surfaces. */
export function appRailButtonClassName(active: boolean): string {
  return cn(
    "size-11 rounded-lg motion-reduce:transition-none",
    SIDEBAR_ROW_FOCUS_CLASS_NAME,
    // In forced colors, a background mask otherwise paints in the window color.
    "forced-colors:[&_[data-slot=central-icon]]:forced-color-adjust-none forced-colors:[&_[data-slot=central-icon]]:bg-[ButtonText] forced-colors:aria-[current=page]:outline",
    active ? SIDEBAR_ROW_ACTIVE_CLASS_NAME : cn("text-foreground/70", SIDEBAR_ROW_HOVER_CLASS_NAME),
  );
}

export const APP_RAIL_LABEL_KEYS = {
  home: "common:home",
  spaces: "common:spaces",
  inbox: "workspace:inbox",
  canvas: "workspace:canvasTitle",
  kanban: "workspace:view_kanban",
  tasks: "chat:tasks",
  pullRequests: "workspace:codeReview",
  automations: "automation:detail_breadcrumb",
  studio: "common:hubs",
  mates: "mates:railLabel",
  settings: "workspace:toast_settings",
  "editor:file": "workspace:toolCallDetails_filesSection",
  "editor:diff": "workspace:toolCallDetails_diffSection",
  "editor:search": "workspace:primaryActions_search",
} as const satisfies Record<RailItemId | `editor:${EditorRailItem["id"]}`, string>;

// The tooltip mounts on demand. Keep list selection out of sidebar updates during streaming.
function RailPreview({ item, label }: { item: AppRailItem; label: string }) {
  const rows = item.preview?.() ?? [];
  if (!rows.length && !item.badge)
    return <span className="text-ui [overflow-wrap:anywhere]">{label}</span>;
  return (
    <div className="max-w-full py-1 text-start text-ui [overflow-wrap:anywhere]">
      <div className="font-medium">{label}</div>
      {item.badge && (
        <div className="text-ui-sm text-muted-foreground">{item.badge.accessibleLabel}</div>
      )}
      {rows.length > 0 && (
        <ul className="mt-1.5 grid w-64 max-w-full gap-2 border-t border-border pt-1.5">
          {rows.map((row) => (
            <li key={row.id} className="truncate text-foreground/85" dir="auto">
              {row.content}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AppRailButton({ item }: { item: AppRailItem }) {
  const { t } = useTranslation();

  const labelKey = Object.hasOwn(APP_RAIL_LABEL_KEYS, item.id)
    ? APP_RAIL_LABEL_KEYS[item.id as keyof typeof APP_RAIL_LABEL_KEYS]
    : undefined;
  const itemLabel = labelKey ? t(labelKey) : item.label;
  const label = item.badge
    ? t("common:symbol9", { value0: itemLabel, value1: item.badge.accessibleLabel })
    : itemLabel;
  const button = (
    <SidebarIconButton
      icon={item.glyphs.active}
      iconClassName={APP_RAIL_GLYPH_CLASS_NAME}
      label={label}
      size="lg"
      tooltip={<RailPreview item={item} label={itemLabel} />}
      tooltipSide="right"
      tooltipClassName="transition-none"
      aria-current={item.active ? "page" : undefined}
      className={appRailButtonClassName(item.active)}
      onClick={item.onSelect}
      {...(item.onMouseEnter ? { onMouseEnter: item.onMouseEnter } : {})}
      {...(item.onFocus ? { onFocus: item.onFocus } : {})}
    />
  );
  return (
    // The app tour finds rail destinations by their item id.
    <div className="relative shrink-0" data-app-tour={item.id}>
      {button}
      {/* Same corner dot as the Activity bell's unread marker; the count is in the tooltip. */}
      {item.badge ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-1 right-1 size-2 rounded-full bg-[var(--color-text-accent)]"
        />
      ) : null}
    </div>
  );
}

/** The editor view's Files / Diff / Search as rail items (see editorRailStore). */
function editorRailItem(item: EditorRailItem): AppRailItem {
  return {
    id: `editor:${item.id}`,
    glyphs: sameGlyphs(item.glyph),
    label: item.label,
    badge: null,
    active: item.active,
    onSelect: item.onSelect,
  };
}

export function AppRail({
  items,
  shortcuts,
  moreSlot,
  bottomItems,
  bottomSlot,
  onContextMenu,
}: AppRailProps) {
  const { t } = useTranslation();

  // While an editor view is open its panes take the rail's active slot: the
  // fixed items stay reachable but none reads as the current section.
  const editorItems = useEditorRailStore((store) => store.items);
  const fixedItems = editorItems ? items.map((item) => ({ ...item, active: false })) : items;
  return (
    <TooltipProvider delay={100} timeout={400}>
      <nav
        aria-label={t("common:primary")}
        onContextMenu={onContextMenu}
        className="flex w-(--app-rail-width) shrink-0 flex-col items-center gap-1 py-2 font-system-ui"
      >
        <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto [scrollbar-width:none]">
          {fixedItems.map((item) => (
            <AppRailButton key={item.id} item={item} />
          ))}
          {editorItems && editorItems.length > 0 ? (
            <div
              role="group"
              aria-label={t("workspace:editorPanes")}
              className="flex w-full flex-col items-center gap-1"
            >
              <div
                aria-hidden
                className="my-1 h-px w-5 shrink-0 bg-[var(--app-rail-inset-border)]"
              />
              {editorItems.map((item) => (
                <AppRailButton key={item.id} item={editorRailItem(item)} />
              ))}
            </div>
          ) : null}
          {shortcuts.length > 0 ? (
            <>
              <div
                aria-hidden
                className="my-1 h-px w-5 shrink-0 bg-[var(--app-rail-inset-border)]"
              />
              {shortcuts.map((item) => (
                <AppRailButton key={item.id} item={item} />
              ))}
            </>
          ) : null}
          {moreSlot}
        </div>
        <div className="flex shrink-0 flex-col items-center gap-1">
          {bottomSlot}
          {bottomItems.map((item) => (
            <AppRailButton key={item.id} item={item} />
          ))}
        </div>
      </nav>
    </TooltipProvider>
  );
}

const AppRailSlotContext = createContext<HTMLElement | null>(null);

/** Provided by the route shell with the element the rail renders into. */
export const AppRailSlotProvider = AppRailSlotContext.Provider;

/** The element the rail renders into (null until the shell mounts); anchors rail popovers. */
export function useAppRailSlot(): HTMLElement | null {
  return useContext(AppRailSlotContext);
}

/** Renders the rail into the shell's slot; nothing until the slot is mounted. */
export function AppRailPortal(props: AppRailProps) {
  const slot = useContext(AppRailSlotContext);
  return slot ? createPortal(<AppRail {...props} />, slot) : null;
}
