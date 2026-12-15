import type { CanvasStreamEvent, ThreadId } from "@synara/contracts";
import { useEffect, useState } from "react";
import { create } from "zustand";

export type CanvasSelectionItem =
  | { kind: "frame"; frameId: string }
  | { kind: "layer"; frameId: string; layerId: string };

export const selectionKey = (item: CanvasSelectionItem) =>
  item.kind === "frame" ? `frame:${item.frameId}` : `layer:${item.frameId}:${item.layerId}`;

export type CanvasTool = "move" | "hand" | "frame" | "rectangle" | "text" | "comment";

type PageSelection = { workId: string; pageId: string; items: readonly CanvasSelectionItem[] };
export type CanvasPanelRequest = {
  kind: "layers" | "collapse" | "rename";
  key?: string;
  nonce: number;
};

export type CanvasRevealRequest = {
  workId: string;
  pageId: string;
  items: readonly CanvasSelectionItem[];
  nonce: number;
};

type CanvasEditorState = {
  selection: Readonly<Record<string, PageSelection>>;
  tool: CanvasTool;
  setSelection: (workId: string, pageId: string, items: readonly CanvasSelectionItem[]) => void;
  setTool: (tool: CanvasTool) => void;
  dismissedChip: Readonly<Record<string, string>>;
  dismissChip: (threadId: ThreadId, signature: string) => void;
  panelHover: CanvasSelectionItem | null;
  setPanelHover: (item: CanvasSelectionItem | null) => void;
  canvasHover: CanvasSelectionItem | null;
  setCanvasHover: (item: CanvasSelectionItem | null) => void;
  uiHidden: boolean;
  toggleUi: () => void;
  commentsHidden: boolean;
  toggleComments: () => void;
  panelRequest: CanvasPanelRequest | null;
  requestPanel: (request: Omit<CanvasPanelRequest, "nonce">) => void;
  revealRequest: CanvasRevealRequest | null;
  requestReveal: (request: Omit<CanvasRevealRequest, "nonce">) => void;
  shownBeside: Readonly<Record<string, { workId: string; count: number }>>;
  showBeside: (threadId: ThreadId, workId: string) => () => void;
};

export const selectionSignature = (selection: PageSelection | undefined) =>
  selection
    ? `${selection.workId}/${selection.pageId}/${selection.items.map(selectionKey).join(",")}`
    : "";

export const useCanvasEditorStore = create<CanvasEditorState>((set) => ({
  selection: {},
  tool: "move",
  dismissedChip: {},
  setSelection: (workId, pageId, items) =>
    set((state) => {
      const previous = state.selection[workId];
      if (
        previous?.pageId === pageId &&
        previous.items.length === items.length &&
        previous.items.every((item, index) => selectionKey(item) === selectionKey(items[index]!))
      )
        return state;
      return { selection: { ...state.selection, [workId]: { workId, pageId, items } } };
    }),
  setTool: (tool) => set({ tool }),
  dismissChip: (threadId, signature) =>
    set((state) => ({ dismissedChip: { ...state.dismissedChip, [threadId]: signature } })),
  panelHover: null,
  setPanelHover: (panelHover) => set({ panelHover }),
  canvasHover: null,
  setCanvasHover: (canvasHover) => set({ canvasHover }),
  uiHidden: false,
  toggleUi: () => set((state) => ({ uiHidden: !state.uiHidden })),
  commentsHidden: false,
  toggleComments: () => set((state) => ({ commentsHidden: !state.commentsHidden })),
  panelRequest: null,
  requestPanel: (request) =>
    set((state) => ({
      panelRequest: { ...request, nonce: (state.panelRequest?.nonce ?? 0) + 1 },
    })),
  revealRequest: null,
  requestReveal: (request) =>
    set((state) => ({
      revealRequest: { ...request, nonce: (state.revealRequest?.nonce ?? 0) + 1 },
    })),
  shownBeside: {},
  showBeside: (threadId, workId) => {
    set((state) => {
      const current = state.shownBeside[threadId];
      const count = current?.workId === workId ? current.count + 1 : 1;
      return { shownBeside: { ...state.shownBeside, [threadId]: { workId, count } } };
    });
    return () =>
      set((state) => {
        const current = state.shownBeside[threadId];
        if (current?.workId !== workId) return state;
        const next = { ...state.shownBeside };
        if (current.count > 1) next[threadId] = { workId, count: current.count - 1 };
        else delete next[threadId];
        return { shownBeside: next };
      });
  },
}));

type Activity = { threadId: ThreadId; expiresAt: number };
type ActivityEvent = Extract<CanvasStreamEvent, { type: "activity" }>;
export type CanvasAgentActivityKind = NonNullable<ActivityEvent["kind"]>;
export type CanvasLayerActivity = {
  threadId: ThreadId;
  kind: CanvasAgentActivityKind;
  at: number;
  expiresAt: number;
};
export const FRAME_ACTIVITY_KEY = "";
type ActivityState = {
  frames: Readonly<Record<string, Readonly<Record<string, Activity>>>>;
  layers: Readonly<
    Record<string, Readonly<Record<string, Readonly<Record<string, CanvasLayerActivity>>>>>
  >;
  record: (event: ActivityEvent) => void;
};

export const canvasActivityKey = (workId: string, pageId: string) => `${workId}/${pageId}`;
const frameKey = canvasActivityKey;

const live = <A extends { expiresAt: number; threadId: ThreadId }>(
  entries: Readonly<Record<string, A>> | undefined,
  now: number,
  endedThread: ThreadId | null,
) =>
  Object.fromEntries(
    Object.entries(entries ?? {}).filter(
      ([, entry]) => entry.expiresAt > now && entry.threadId !== endedThread,
    ),
  );

export const useCanvasActivityStore = create<ActivityState>((set) => ({
  frames: {},
  layers: {},
  record: (event) =>
    set((state) => {
      const key = frameKey(event.workId, event.pageId);
      const now = Date.now();
      const ended = event.ended ? event.threadId : null;
      const previous = state.frames[key];
      const page: Record<string, Activity> = live(previous, now, ended);
      const pageLayers: Record<string, Record<string, CanvasLayerActivity>> = {};
      for (const [frameId, entries] of Object.entries(state.layers[key] ?? {})) {
        const kept = live(entries, now, ended);
        if (Object.keys(kept).length > 0) pageLayers[frameId] = kept;
      }
      if (!ended) {
        const expiresAt = Date.parse(event.expiresAt);
        const kind = event.kind ?? "write";
        if (kind !== "read")
          for (const frameId of event.frameIds)
            page[frameId] = { threadId: event.threadId, expiresAt };
        for (const frameId of event.frameIds) {
          const entry = { threadId: event.threadId, kind, at: now, expiresAt };
          const ids = event.layerIds?.[frameId];
          const frame = { ...pageLayers[frameId] };
          for (const id of ids?.length ? ids : [FRAME_ACTIVITY_KEY]) frame[id] = entry;
          pageLayers[frameId] = frame;
        }
      }
      const outlineUnchanged =
        previous !== undefined &&
        (ended !== null || event.kind === "read") &&
        Object.keys(page).length === Object.keys(previous).length;
      return {
        frames: outlineUnchanged ? state.frames : { ...state.frames, [key]: page },
        layers: { ...state.layers, [key]: pageLayers },
      };
    }),
}));

export type CanvasPaneOpenRequest = { threadId: ThreadId; workId: string; pageId: string };

export type CanvasPaneSurfaced = Readonly<Record<string, readonly string[]>>;

export function canvasPaneRequestFor(
  event: ActivityEvent,
  surfaced: CanvasPaneSurfaced,
): { request: CanvasPaneOpenRequest | null; surfaced: CanvasPaneSurfaced } {
  if (event.ended) {
    if (!(event.threadId in surfaced)) return { request: null, surfaced };
    const { [event.threadId]: _ended, ...rest } = surfaced;
    return { request: null, surfaced: rest };
  }
  const works = surfaced[event.threadId] ?? [];
  if ((event.kind ?? "write") === "read" || works.includes(event.workId))
    return { request: null, surfaced };
  return {
    request: { threadId: event.threadId, workId: event.workId, pageId: event.pageId },
    surfaced: { ...surfaced, [event.threadId]: [...works, event.workId] },
  };
}

type CanvasPaneRequestState = {
  surfaced: CanvasPaneSurfaced;
  pending: readonly CanvasPaneOpenRequest[];
  noteActivity: (event: ActivityEvent) => void;
  take: () => CanvasPaneOpenRequest[];
};

export const useCanvasPaneRequestStore = create<CanvasPaneRequestState>((set, get) => ({
  surfaced: {},
  pending: [],
  noteActivity: (event) =>
    set((state) => {
      const next = canvasPaneRequestFor(event, state.surfaced);
      if (next.surfaced === state.surfaced) return {};
      const request = next.request;
      return {
        surfaced: next.surfaced,
        pending: request
          ? [
              ...state.pending.filter(
                (entry) => entry.threadId !== request.threadId || entry.workId !== request.workId,
              ),
              request,
            ]
          : state.pending,
      };
    }),
  take: () => {
    const taken = [...get().pending];
    if (taken.length) set({ pending: [] });
    return taken;
  },
}));

export function canvasLayerActivity(
  state: Pick<ActivityState, "layers">,
  workId: string,
  pageId: string,
  frameId: string,
  now = Date.now(),
): ReadonlyMap<string, CanvasLayerActivity> {
  return new Map(
    Object.entries(state.layers[frameKey(workId, pageId)]?.[frameId] ?? {}).filter(
      ([, entry]) => entry.expiresAt > now,
    ),
  );
}

export function useActiveAgentFrames(workId: string, pageId: string | undefined) {
  const page = useCanvasActivityStore((state) =>
    pageId ? state.frames[frameKey(workId, pageId)] : undefined,
  );
  const [now, setNow] = useState(() => Date.now());
  const next = page
    ? Math.min(
        ...Object.values(page)
          .map((activity) => activity.expiresAt)
          .filter((expiresAt) => expiresAt > now),
      )
    : Infinity;
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [next]);
  return new Set(
    Object.entries(page ?? {})
      .filter(([, activity]) => activity.expiresAt > now)
      .map(([frameId]) => frameId),
  );
}

export function useActiveAgentPages(workId: string): ReadonlySet<string> {
  const frames = useCanvasActivityStore((state) => state.frames);
  const [now, setNow] = useState(() => Date.now());
  const prefix = `${workId}/`;
  const live = Object.entries(frames).filter(([key]) => key.startsWith(prefix));
  const expiries = live.flatMap(([, page]) =>
    Object.values(page)
      .map((activity) => activity.expiresAt)
      .filter((expiresAt) => expiresAt > now),
  );
  const next = expiries.length ? Math.min(...expiries) : Infinity;
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [next]);
  return new Set(
    live
      .filter(([, page]) => Object.values(page).some((activity) => activity.expiresAt > now))
      .map(([key]) => key.slice(prefix.length)),
  );
}
