import { isPinnedSiteId, PINNED_SITE_IDS, type PinnedSiteId } from "@synara/shared/browserSession";
import type { ProjectId, SpaceId } from "@synara/contracts";

import {
  groupItemsBySpace,
  orderedSpaceIdsForPicker,
  spaceDisplayName,
  spaceKey,
  VOID_SPACE_KEY,
  type VoidSpacePresentation,
} from "./lib/spaceGrouping";
import { normalizeIdOrder, normalizeKnownIds, placeNewIdAfter } from "./lib/orderedIds";
import type { SidebarNavItemId } from "./sidebarNavOrdering";
import type { Space } from "./types";
import { t } from "~/i18n";

export const RAIL_PANEL_ITEM_IDS = ["home", "spaces"] as const;
export type RailPanelItemId = (typeof RAIL_PANEL_ITEM_IDS)[number];
export type RailRouteItemId =
  | Exclude<SidebarNavItemId, "newThread">
  | PinnedSiteId
  | "studio"
  | "mates"
  | "settings";
export type RailItemId = RailPanelItemId | RailRouteItemId;

export const RAIL_ORDERABLE_ITEM_IDS = [
  "home",
  "infinity",
  "inbox",
  "canvas",
  "spaces",
  "kanban",
  "tasks",
  "pullRequests",
  "automations",
  "studio",
  "mates",
  ...PINNED_SITE_IDS,
] as const;
export type RailOrderableItemId = (typeof RAIL_ORDERABLE_ITEM_IDS)[number];
export const DEFAULT_HIDDEN_RAIL_ITEMS: readonly RailOrderableItemId[] = [
  "spaces",
  "kanban",
  "pullRequests",
  "automations",
  "studio",
];

const RAIL_ORDERABLE_ITEM_ID_SET: ReadonlySet<string> = new Set(RAIL_ORDERABLE_ITEM_IDS);

export function isRailOrderableItemId(value: string): value is RailOrderableItemId {
  return RAIL_ORDERABLE_ITEM_ID_SET.has(value);
}

export function railItemCanHide(id: RailOrderableItemId): boolean {
  return id !== "home";
}

export function normalizeRailItemOrder(order: readonly string[]): RailOrderableItemId[] {
  const normalized = normalizeIdOrder(order, RAIL_ORDERABLE_ITEM_IDS, isRailOrderableItemId);
  const withInbox = placeNewIdAfter(normalized, order, "inbox", "home");
  // Infinity joins next to Home too, ahead of Inbox as in the default order.
  const withInfinity = placeNewIdAfter(withInbox, order, "infinity", "home");
  // SynMate joins right after Home in orders saved before it existed.
  return placeNewIdAfter(withInfinity, order, "mates", "home");
}

export function normalizeHiddenRailItems(hidden: readonly string[]): RailOrderableItemId[] {
  return normalizeKnownIds(hidden, isRailOrderableItemId).filter(railItemCanHide);
}

export interface RailAvailability {
  readonly studioAvailable: boolean;
  readonly inboxAvailable: boolean;
  readonly matesAvailable: boolean;
  readonly pinnedSiteIds?: readonly PinnedSiteId[];
  /** Whether this host offers Synara Infinity (all builds, see INFINITY_ON). */
  readonly infinityAvailable: boolean;
}

export function isRailItemAvailable(id: RailOrderableItemId, availability: RailAvailability) {
  if (isPinnedSiteId(id)) return availability.pinnedSiteIds?.includes(id) === true;
  if (id === "studio") return availability.studioAvailable;
  if (id === "mates") return availability.matesAvailable;
  if (id === "inbox") return availability.inboxAvailable;
  if (id === "infinity") return availability.infinityAvailable;
  return true;
}

export function buildRailItemOrder(
  input: {
    order: readonly RailOrderableItemId[];
    hidden: ReadonlySet<RailOrderableItemId>;
    activeItem: RailItemId;
  } & RailAvailability,
): RailOrderableItemId[] {
  return input.order.filter(
    (id) => isRailItemAvailable(id, input) && (!input.hidden.has(id) || id === input.activeItem),
  );
}

export type RailShortcut =
  | { readonly kind: "space"; readonly key: string; readonly spaceId: SpaceId | null }
  | { readonly kind: "project"; readonly key: string; readonly projectId: ProjectId };

const SPACE_SHORTCUT_PREFIX = "space:";
const PROJECT_SHORTCUT_PREFIX = "project:";

export function railSpaceShortcutKey(spaceId: SpaceId | null): string {
  return `${SPACE_SHORTCUT_PREFIX}${spaceKey(spaceId)}`;
}

export function railProjectShortcutKey(projectId: ProjectId): string {
  return `${PROJECT_SHORTCUT_PREFIX}${projectId}`;
}

export function resolveRailShortcuts(input: {
  keys: readonly string[];
  spaceIds: ReadonlySet<SpaceId>;
  projectIds: ReadonlySet<ProjectId>;
}): RailShortcut[] {
  const seen = new Set<string>();
  const shortcuts: RailShortcut[] = [];
  for (const key of input.keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (key.startsWith(SPACE_SHORTCUT_PREFIX)) {
      const id = key.slice(SPACE_SHORTCUT_PREFIX.length);
      if (id === VOID_SPACE_KEY) {
        shortcuts.push({ kind: "space", key, spaceId: null });
      } else if (input.spaceIds.has(id as SpaceId)) {
        shortcuts.push({ kind: "space", key, spaceId: id as SpaceId });
      }
    } else if (key.startsWith(PROJECT_SHORTCUT_PREFIX)) {
      const id = key.slice(PROJECT_SHORTCUT_PREFIX.length) as ProjectId;
      if (input.projectIds.has(id)) shortcuts.push({ kind: "project", key, projectId: id });
    }
  }
  return shortcuts;
}

export function toggleRailShortcutKey(keys: readonly string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((entry) => entry !== key) : [...keys, key];
}

export function resolveActiveRailShortcutKey(input: {
  activeItem: RailItemId;
  activeSpaceId: SpaceId | null;
  spacesProjectId: ProjectId | null;
  shortcuts: readonly RailShortcut[];
}): string | null {
  for (const shortcut of input.shortcuts) {
    if (
      shortcut.kind === "space" &&
      input.activeItem === "home" &&
      shortcut.spaceId === input.activeSpaceId
    ) {
      return shortcut.key;
    }
    if (
      shortcut.kind === "project" &&
      input.activeItem === "spaces" &&
      shortcut.projectId === input.spacesProjectId
    ) {
      return shortcut.key;
    }
  }
  return null;
}

/**
 * Whether the panel column shows next to the rail for the active item. Every section either
 * owns a panel (Home/Spaces: projects and threads; Automations, Studio, Settings: their own
 * lists) or takes the full width: Canvas, Infinity, Kanban, Tasks, Pull requests, and Inbox
 * each own their page layout.
 */
export function railItemShowsPanel(id: RailItemId): boolean {
  return (
    !isPinnedSiteId(id) &&
    id !== "canvas" &&
    id !== "infinity" &&
    id !== "kanban" &&
    id !== "tasks" &&
    id !== "pullRequests" &&
    id !== "inbox"
  );
}

function matchesRoute(pathname: string, route: string): boolean {
  return pathname === route || pathname.startsWith(`${route}/`);
}

export function railItemForPathname(pathname: string): RailRouteItemId | null {
  const site = PINNED_SITE_IDS.find((id) => matchesRoute(pathname, `/sites/${id}`));
  if (site) return site;
  if (matchesRoute(pathname, "/canvas")) return "canvas";
  if (matchesRoute(pathname, "/infinity")) return "infinity";
  if (matchesRoute(pathname, "/inbox")) return "inbox";
  if (matchesRoute(pathname, "/kanban")) return "kanban";
  if (matchesRoute(pathname, "/tasks")) return "tasks";
  if (matchesRoute(pathname, "/pull-requests")) return "pullRequests";
  if (matchesRoute(pathname, "/automations")) return "automations";
  if (matchesRoute(pathname, "/mates")) return "mates";
  // The rail item keeps its stored id "studio"; Hubs live at /hubs with legacy redirects.
  if (
    matchesRoute(pathname, "/hubs") ||
    matchesRoute(pathname, "/groups") ||
    matchesRoute(pathname, "/studio")
  )
    return "studio";
  if (matchesRoute(pathname, "/settings")) return "settings";
  return null;
}

export function reconcileActiveRailItem(input: {
  current: RailItemId;
  pathname: string;
  onStudioSurface: boolean;
  panelView: RailPanelItemId;
}): RailItemId {
  return (
    railItemForPathname(input.pathname) ?? (input.onStudioSurface ? "studio" : input.panelView)
  );
}

export interface RailSpacesSection<T> {
  readonly key: string;
  readonly spaceId: SpaceId | null;
  readonly name: string;
  readonly items: ReadonlyArray<T>;
}

export function buildRailSpacesSections<T>(
  input: {
    items: ReadonlyArray<T>;
    spaces: ReadonlyArray<Space>;
    activeSpaceId: SpaceId | null;
    spaceIdOf: (item: T) => SpaceId | null;
    voidSpace: VoidSpacePresentation;
  },
  translate: typeof t = t,
): RailSpacesSection<T>[] {
  const groups = groupItemsBySpace(input, translate);
  const groupByKey = new Map(groups.map((group) => [group.key, group]));
  const orderedKeys = new Set<string>();
  const sections: RailSpacesSection<T>[] = [];
  for (const spaceId of orderedSpaceIdsForPicker(input.spaces, input.activeSpaceId)) {
    const key = spaceKey(spaceId);
    orderedKeys.add(key);
    const group = groupByKey.get(key);
    if (!group && spaceId === null) continue;
    sections.push({
      key,
      spaceId,
      name: group?.name ?? spaceDisplayName(spaceId, input.spaces, input.voidSpace, translate),
      items: group?.items ?? [],
    });
  }
  for (const group of groups) {
    if (!orderedKeys.has(group.key)) {
      sections.push({
        key: group.key,
        spaceId: group.spaceId,
        name: group.name,
        items: group.items,
      });
    }
  }
  if (sections.length === 0) {
    sections.push({ key: spaceKey(null), spaceId: null, name: input.voidSpace.name, items: [] });
  }
  return sections;
}
