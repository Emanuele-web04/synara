// FILE: surfaces.logic.ts
// Purpose: Surfaces' pure rules. A surface is any page of the app (its path, the same routes the
//          main window shows) in a window of its own: where that window sits, and how (collapsed
//          to its header, zoom, above other apps). The saved list is read defensively, since it
//          outlives versions of this code.
// Layer: Web domain logic (no I/O)
// Exports: Surface, SurfaceContent, SurfaceBounds, MAX_SURFACES, readSavedSurfaces, openSurface,
//          stepSurfaceZoom, surfaceWindowFeatures, surfacePath, newSurfaceId,
//          surfaceContentForLocation

export type SurfaceContent =
  | { readonly kind: "thread"; readonly threadId: string }
  /** Mates, on one mate; null is the main mate. */
  | { readonly kind: "mates"; readonly mateId: string | null }
  | { readonly kind: "inbox" }
  | { readonly kind: "tasks" }
  | { readonly kind: "project"; readonly projectId: string };

export type SurfaceKind = SurfaceContent["kind"];

/** Screen position and size in CSS px. The height is the expanded one, also while collapsed. */
export interface SurfaceBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Surface {
  readonly id: string;
  /** The page it shows, as the main window's router would: "/inbox", "/<threadId>". */
  readonly path: string;
  /** Null until the window has been placed once: the desktop app picks a spot. */
  readonly bounds: SurfaceBounds | null;
  readonly collapsed: boolean;
  readonly zoom: number;
  readonly alwaysOnTop: boolean;
}

/** More windows than this is a mistake, not a workflow. */
export const MAX_SURFACES = 8;

export const SURFACE_ZOOM_STEPS = [0.67, 0.75, 0.85, 1, 1.1, 1.25, 1.5] as const;
const DEFAULT_ZOOM = 1;
// Wider than tall, so a popped page keeps the shape of a small screen.
const DEFAULT_SIZE = { width: 800, height: 520 } as const;
const MAX_PATH_LENGTH = 2000;
const MAX_ID_LENGTH = 64;
const CASCADE_OFFSET = 32;

export function newSurfaceId(random: () => number = Math.random): string {
  return `s-${Math.floor(random() * 36 ** 8)
    .toString(36)
    .padStart(8, "0")}`;
}

/**
 * Opens `path`: a surface already showing it is reused (the caller brings its window forward),
 * otherwise a new one joins the list unless the list is full.
 */
export function openSurface(
  surfaces: readonly Surface[],
  path: string,
  id: string,
): { readonly surfaces: readonly Surface[]; readonly id: string | null } {
  const existing = surfaces.find((surface) => surface.path === path);
  if (existing) {
    return {
      surfaces: surfaces.map((surface) =>
        surface === existing ? { ...surface, collapsed: false } : surface,
      ),
      id: existing.id,
    };
  }
  if (surfaces.length >= MAX_SURFACES) return { surfaces, id: null };
  // Cascade from the last window so a new one never hides it; the desktop app keeps it on screen.
  const last = surfaces.at(-1)?.bounds;
  const bounds = last ? { ...last, x: last.x + CASCADE_OFFSET, y: last.y + CASCADE_OFFSET } : null;
  return {
    surfaces: [
      ...surfaces,
      { id, path, bounds, collapsed: false, zoom: DEFAULT_ZOOM, alwaysOnTop: true },
    ],
    id,
  };
}

/** The path that shows `content` in the app's router. */
export function surfacePath(content: SurfaceContent): string {
  switch (content.kind) {
    case "thread":
      return `/${encodeURIComponent(content.threadId)}`;
    case "mates":
      return content.mateId ? `/mates?mate=${encodeURIComponent(content.mateId)}` : "/mates";
    case "inbox":
      return "/inbox";
    case "tasks":
      return "/tasks";
    case "project":
      return `/kanban/${encodeURIComponent(content.projectId)}`;
  }
}

/** The next zoom step in `direction`; 0 resets. Off-step values snap to the nearest step. */
export function stepSurfaceZoom(zoom: number, direction: 1 | -1 | 0): number {
  if (direction === 0) return DEFAULT_ZOOM;
  const steps: readonly number[] = SURFACE_ZOOM_STEPS;
  const next =
    direction === 1
      ? steps.find((step) => step > zoom + 0.001)
      : steps.toReversed().find((step) => step < zoom - 0.001);
  return next ?? (direction === 1 ? steps[steps.length - 1]! : steps[0]!);
}

/** window.open's features for a surface; the desktop app keeps the window on a display. */
export function surfaceWindowFeatures(bounds: SurfaceBounds | null): string {
  const size = bounds ?? DEFAULT_SIZE;
  const parts = ["popup", `width=${Math.round(size.width)}`, `height=${Math.round(size.height)}`];
  if (bounds) parts.push(`left=${Math.round(bounds.x)}`, `top=${Math.round(bounds.y)}`);
  return parts.join(",");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function readBounds(value: unknown): SurfaceBounds | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  if (![x, y, width, height].every(isFiniteNumber)) return null;
  if ((width as number) <= 0 || (height as number) <= 0) return null;
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}

/**
 * The saved list as this version understands it: an entry it cannot read is dropped (never the
 * whole list), as are duplicate ids and anything past the cap.
 */
export function readSavedSurfaces(value: unknown): Surface[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const surfaces: Surface[] = [];
  for (const entry of value) {
    if (surfaces.length >= MAX_SURFACES) break;
    if (!isRecord(entry) || typeof entry.id !== "string") continue;
    const { id } = entry;
    if (!/^[a-z0-9-]+$/.test(id) || id.length > MAX_ID_LENGTH || seen.has(id)) continue;
    const path = entry.path;
    if (typeof path !== "string" || !path.startsWith("/") || path.length > MAX_PATH_LENGTH)
      continue;
    const zoom = isFiniteNumber(entry.zoom) ? entry.zoom : DEFAULT_ZOOM;
    seen.add(id);
    surfaces.push({
      id,
      path,
      bounds: readBounds(entry.bounds),
      collapsed: entry.collapsed === true,
      zoom: Math.min(Math.max(zoom, SURFACE_ZOOM_STEPS[0]), SURFACE_ZOOM_STEPS.at(-1)!),
      alwaysOnTop: entry.alwaysOnTop !== false,
    });
  }
  return surfaces;
}

/** First path segments that are pages, not a chat's id. */
const PAGE_SEGMENTS = new Set([
  "automations",
  "canvas",
  "groups",
  "hubs",
  "inbox",
  "kanban",
  "link",
  "mates",
  "plugins",
  "pull-requests",
  "remote",
  "settings",
  "studio",
  "tasks",
]);

/** What "Pop out this page" shows for the main window's location, or null when it can't. */
export function surfaceContentForLocation(pathname: string, search: string): SurfaceContent | null {
  const segments = pathname.split("/").filter(Boolean);
  const [first, second] = segments;
  if (!first) return null;
  switch (first) {
    case "mates":
      return { kind: "mates", mateId: new URLSearchParams(search).get("mate") || null };
    case "inbox":
      // The Inbox and its chat view (/inbox/chat) are one page.
      return { kind: "inbox" };
    case "tasks":
      return segments.length === 1 ? { kind: "tasks" } : null;
    case "kanban":
      return second && segments.length === 2 ? { kind: "project", projectId: second } : null;
    default:
      return segments.length === 1 && !PAGE_SEGMENTS.has(first)
        ? { kind: "thread", threadId: decodeURIComponent(first) }
        : null;
  }
}
