// FILE: surfaces.logic.ts
// Purpose: Surfaces' pure rules. A surface is a page shown in a window of its own: what it shows
//          (a chat, Mates or one mate, Inbox, Tasks, a project), where its window sits, and how
//          (collapsed to its header, zoom, above other apps). The saved list is read defensively,
//          since it outlives versions of this code.
// Layer: Web domain logic (no I/O)
// Exports: Surface, SurfaceContent, SurfaceBounds, MAX_SURFACES, readSavedSurfaces, openSurface,
//          stepSurfaceZoom, surfaceWindowFeatures, sameSurfaceContent, newSurfaceId,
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
  readonly content: SurfaceContent;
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
const DEFAULT_SIZE = { width: 420, height: 640 } as const;
const MAX_ID_LENGTH = 64;

export function newSurfaceId(random: () => number = Math.random): string {
  return `s-${Math.floor(random() * 36 ** 8)
    .toString(36)
    .padStart(8, "0")}`;
}

export function sameSurfaceContent(left: SurfaceContent, right: SurfaceContent): boolean {
  switch (left.kind) {
    case "thread":
      return right.kind === "thread" && right.threadId === left.threadId;
    case "mates":
      // One Mates window: switching mates happens inside it.
      return right.kind === "mates";
    case "project":
      return right.kind === "project" && right.projectId === left.projectId;
    default:
      return right.kind === left.kind;
  }
}

/**
 * Opens `content`: a surface already showing it is reused (the caller brings its window
 * forward), otherwise a new one joins the list unless the list is full.
 */
export function openSurface(
  surfaces: readonly Surface[],
  content: SurfaceContent,
  id: string,
): { readonly surfaces: readonly Surface[]; readonly id: string | null } {
  const existing = surfaces.find((surface) => sameSurfaceContent(surface.content, content));
  if (existing) {
    return {
      surfaces: surfaces.map((surface) =>
        surface === existing ? { ...surface, content, collapsed: false } : surface,
      ),
      id: existing.id,
    };
  }
  if (surfaces.length >= MAX_SURFACES) return { surfaces, id: null };
  return {
    surfaces: [
      ...surfaces,
      { id, content, bounds: null, collapsed: false, zoom: DEFAULT_ZOOM, alwaysOnTop: true },
    ],
    id,
  };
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
const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 200;
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function readContent(value: unknown): SurfaceContent | null {
  if (!isRecord(value)) return null;
  switch (value.kind) {
    case "thread":
      return isId(value.threadId) ? { kind: "thread", threadId: value.threadId } : null;
    case "mates":
      return value.mateId === null || isId(value.mateId)
        ? { kind: "mates", mateId: value.mateId }
        : null;
    case "inbox":
    case "tasks":
      return { kind: value.kind };
    case "project":
      return isId(value.projectId) ? { kind: "project", projectId: value.projectId } : null;
    default:
      return null;
  }
}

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
    const content = readContent(entry.content);
    if (!content) continue;
    const zoom = isFiniteNumber(entry.zoom) ? entry.zoom : DEFAULT_ZOOM;
    seen.add(id);
    surfaces.push({
      id,
      content,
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
      return segments.length === 1 ? { kind: "inbox" } : null;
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
