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
import {
  CanvasIcon,
  ClockIcon,
  CodeReviewIcon,
  FoldersIcon,
  HomeIcon,
  HubIcon,
  InboxIcon,
  TasksIcon,
} from "~/lib/icons";
import { projectAppearanceKey, type ProjectAppearance } from "~/lib/projectAppearance";
import { cn } from "~/lib/utils";
import {
  SIDEBAR_ROW_ACTIVE_CLASS_NAME,
  SIDEBAR_ROW_HOVER_CLASS_NAME,
  SIDEBAR_SECTION_LABEL_TONE_CLASS_NAME,
} from "~/sidebarRowStyles";
import { ProjectSidebarIcon } from "./ProjectSidebarIcon";
import { MatesMarkIcon } from "./mates/MatesMarkIcon";
import type { SidebarActionBadge } from "./Sidebar.logic";
import { SidebarIconButton } from "./SidebarIconButton";
import { useTranslation } from "~/i18n";

type RailGlyph = ComponentType<{ className?: string }>;
/** A rail button's glyph pair: outline at rest, filled while active (like Codex). */
export type AppRailGlyphs = { readonly idle: RailGlyph; readonly active: RailGlyph };

// Glyph components are cached so a shortcut keeps one component identity across renders.
const glyphCache = new Map<string, AppRailGlyphs>();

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

type SingleGlyphRailItemId =
  | "home"
  | "canvas"
  | "inbox"
  | "pullRequests"
  | "automations"
  | "tasks"
  | "spaces"
  | "studio"
  | "mates";
const RAIL_SINGLE_GLYPHS: Record<SingleGlyphRailItemId, AppRailGlyphs> = {
  home: sameGlyphs(HomeIcon),
  canvas: sameGlyphs(CanvasIcon),
  inbox: sameGlyphs(InboxIcon),
  pullRequests: sameGlyphs(CodeReviewIcon),
  automations: sameGlyphs(ClockIcon),
  tasks: sameGlyphs(TasksIcon),
  spaces: sameGlyphs(FoldersIcon),
  studio: sameGlyphs(HubIcon),
  mates: sameGlyphs(MatesMarkIcon),
};

const RAIL_ITEM_GLYPH_NAMES: Record<Exclude<RailItemId, SingleGlyphRailItemId>, string> = {
  kanban: "columns-3-wide",
  settings: "settings-gear-4",
};

function isSingleGlyphRailItem(id: RailItemId): id is SingleGlyphRailItemId {
  return id in RAIL_SINGLE_GLYPHS;
}

export function railItemGlyphs(id: RailItemId): AppRailGlyphs {
  if (isSingleGlyphRailItem(id)) return RAIL_SINGLE_GLYPHS[id];
  return railCentralGlyphs(RAIL_ITEM_GLYPH_NAMES[id]);
}

export const RAIL_MORE_GLYPHS = railCentralGlyphs("dot-grid-1x3-horizontal");

export type AppRailItem = {
  readonly id: string;
  readonly glyphs: AppRailGlyphs;
  readonly label: string;
  readonly badge: SidebarActionBadge | null;
  readonly active: boolean;
  readonly onSelect: () => void;
  readonly onMouseEnter?: (() => void) | undefined;
  readonly onFocus?: (() => void) | undefined;
};

type AppRailProps = {
  items: ReadonlyArray<AppRailItem>;
  shortcuts: ReadonlyArray<AppRailItem>;
  /** The "…" menu trigger, after the shortcuts. */
  moreSlot?: ReactNode;
  bottomItems: ReadonlyArray<AppRailItem>;
  bottomSlot?: ReactNode;
  onContextMenu?: ((event: MouseEvent) => void) | undefined;
};

export const APP_RAIL_GLYPH_CLASS_NAME = "size-5";

export function appRailButtonClassName(active: boolean): string {
  return cn(
    "size-9 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-border-focus)]",
    active
      ? SIDEBAR_ROW_ACTIVE_CLASS_NAME
      : cn(SIDEBAR_SECTION_LABEL_TONE_CLASS_NAME, SIDEBAR_ROW_HOVER_CLASS_NAME),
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

function AppRailButton({ item }: { item: AppRailItem }) {
  const { t } = useTranslation();

  const labelKey = Object.hasOwn(APP_RAIL_LABEL_KEYS, item.id)
    ? APP_RAIL_LABEL_KEYS[item.id as keyof typeof APP_RAIL_LABEL_KEYS]
    : undefined;
  const itemLabel = labelKey ? t(labelKey) : item.label;
  const label = item.badge
    ? t("common:symbol9", { value0: itemLabel, value1: item.badge.accessibleLabel })
    : itemLabel;
  const glyphs = item.glyphs;
  const button = (
    <SidebarIconButton
      icon={item.active ? glyphs.active : glyphs.idle}
      iconClassName={APP_RAIL_GLYPH_CLASS_NAME}
      label={label}
      size="lg"
      tooltip={label}
      tooltipSide="right"
      aria-current={item.active ? "page" : undefined}
      className={appRailButtonClassName(item.active)}
      onClick={item.onSelect}
      {...(item.onMouseEnter ? { onMouseEnter: item.onMouseEnter } : {})}
      {...(item.onFocus ? { onFocus: item.onFocus } : {})}
    />
  );
  return (
    <div className="relative shrink-0" data-app-tour={item.id}>
      {button}
      {item.badge ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-[var(--color-text-accent)]"
        />
      ) : null}
    </div>
  );
}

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
    <nav
      aria-label={t("common:primary")}
      onContextMenu={onContextMenu}
      className="flex w-(--app-rail-width) shrink-0 flex-col items-center gap-1.5 pt-2.5 pb-2.5 font-system-ui"
    >
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1.5 overflow-y-auto [scrollbar-width:none]">
        {fixedItems.map((item) => (
          <AppRailButton key={item.id} item={item} />
        ))}
        {editorItems && editorItems.length > 0 ? (
          <div
            role="group"
            aria-label={t("workspace:editorPanes")}
            className="flex w-full flex-col items-center gap-1.5"
          >
            <div
              aria-hidden
              className="my-0.5 h-px w-5 shrink-0 bg-[var(--app-rail-inset-border)]"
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
              className="my-0.5 h-px w-5 shrink-0 bg-[var(--app-rail-inset-border)]"
            />
            {shortcuts.map((item) => (
              <AppRailButton key={item.id} item={item} />
            ))}
          </>
        ) : null}
        {moreSlot}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1.5">
        {bottomSlot}
        {bottomItems.map((item) => (
          <AppRailButton key={item.id} item={item} />
        ))}
      </div>
    </nav>
  );
}

const AppRailSlotContext = createContext<HTMLElement | null>(null);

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
