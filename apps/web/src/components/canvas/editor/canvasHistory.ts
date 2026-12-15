import type {
  CanvasCommentThread,
  CanvasExportEntry,
  CanvasFrameLayoutPatch,
  CanvasPage,
  DesignFrame,
  DesignLayerEdit,
  DesignLayerTree,
} from "@synara/contracts";
import {
  applyDesignLayerEdits,
  declaredStyles,
  designLayerSubtree,
  designStyleKey,
} from "@synara/shared/designCanvasLayers";
import { selectionKey, type CanvasSelectionItem } from "../canvasStores";

/** A change the editor can send and later invert. Only the user's own changes are recorded. */
export type CanvasChange =
  | { kind: "edit"; frameId: string; operations: readonly DesignLayerEdit[] }
  /** Selection changes are undo steps; nothing is sent. */
  | { kind: "selection"; items: readonly CanvasSelectionItem[] }
  | {
      kind: "layout";
      frames: readonly CanvasFrameLayoutPatch[];
      /** The page's frames in a new paint order (a layers panel reorder). */
      order?: readonly string[];
    }
  | {
      kind: "restore";
      frames: readonly DesignFrame[];
      removeFrameIds: readonly string[];
      /** Comment threads of restored frames, which removing a frame deletes with it. */
      comments?: readonly CanvasCommentThread[];
    }
  | { kind: "exports"; settings: readonly CanvasExportSettingsPatch[] };

/** Replaces one node's export rows; null removes them. */
export type CanvasExportSettingsPatch = {
  key: string;
  entries: readonly CanvasExportEntry[] | null;
};

/**
 * One sent change and what reverts it. `undo` can need more than one change (a removed frame
 * comes back, then its export rows); `redo` puts the step's result back from any part of it.
 */
export type CanvasHistoryStep = {
  undo: readonly CanvasChange[];
  redo: readonly CanvasChange[];
};

/** One user action. The steps of one gesture or command undo (last first) and redo together. */
export type CanvasHistoryEntry = {
  pageId: string;
  steps: readonly CanvasHistoryStep[];
};

const parentOf = (tree: DesignLayerTree, id: string) => {
  for (const node of tree.nodes)
    if (node.type === "element" && node.children.includes(id)) return node;
  return null;
};

/** The parent and following sibling that put `id` back exactly where it is now. */
export function placementOf(tree: DesignLayerTree, id: string) {
  const parent = parentOf(tree, id);
  const siblings = parent?.children ?? tree.roots;
  const next = siblings[siblings.indexOf(id) + 1];
  return { parentId: parent?.id ?? null, ...(next ? { beforeId: next } : {}) };
}

/** The subtree rooted at `id`, as a standalone forest with the same IDs. */
export const subtreeOf = designLayerSubtree;

const layerOf = (tree: DesignLayerTree, id: string) => tree.nodes.find((node) => node.id === id);

/** Reapply the touched declarations in cascade order, preserving unrelated style edits. */
function invertStylePatch(source: string, patch: Readonly<Record<string, string | null>>) {
  const declared = declaredStyles(source);
  const order = new Map([...declared.keys()].map((key, index) => [key, index]));
  const keys = Object.keys(patch).toSorted(
    (left, right) =>
      (order.get(designStyleKey(left)) ?? order.size) -
      (order.get(designStyleKey(right)) ?? order.size),
  );
  return Object.fromEntries(keys.map((key) => [key, declared.get(designStyleKey(key)) ?? null]));
}

/** A deletion undo must recreate each missing sibling before it can serve as an anchor. */
function orderLayerRestores(operations: DesignLayerEdit[]): DesignLayerEdit[] {
  const inserts = new Map<string, Extract<DesignLayerEdit, { type: "insert_layers" }>>();
  for (const operation of operations) {
    if (operation.type !== "insert_layers") continue;
    for (const id of operation.layers.roots) inserts.set(id, operation);
  }
  if (inserts.size < 2) return operations;
  const result: DesignLayerEdit[] = [];
  const emitted = new Set<DesignLayerEdit>();
  const emit = (operation: DesignLayerEdit) => {
    if (emitted.has(operation)) return;
    emitted.add(operation);
    const anchor =
      operation.type === "insert_layers" && operation.beforeId
        ? inserts.get(operation.beforeId)
        : undefined;
    if (anchor) emit(anchor);
    result.push(operation);
  };
  for (const operation of operations) emit(operation);
  return result;
}

/**
 * Inverse operations computed from the frame as it was before `operations` ran.
 */
export function invertEdit(
  frame: DesignFrame,
  operations: readonly DesignLayerEdit[],
  createdNodeIds: readonly string[],
  after: DesignFrame,
): DesignLayerEdit[] {
  const inverse: DesignLayerEdit[] = [];
  let layers = frame.layers;
  // A combined move/delete such as ungroup saves the subtree that actually reaches delete.
  let tracking =
    operations.some((operation) => operation.type === "move") &&
    operations.some((operation) => operation.type === "delete");
  // `createdNodeIds` covers every insert of the edit: they are removed once, not per insert.
  let insertsInverted = false;
  for (const operation of operations) {
    switch (operation.type) {
      case "set_text": {
        const node = layerOf(layers, operation.nodeId);
        if (node?.type === "text")
          inverse.unshift({ type: "set_text", nodeId: node.id, text: node.text });
        break;
      }
      case "set_styles": {
        const node = layerOf(layers, operation.nodeId);
        if (node?.type !== "element") break;
        // Per property, so undo never discards what an agent changed on the same layer since.
        inverse.unshift({
          type: "set_styles",
          nodeId: node.id,
          styles: invertStylePatch(node.attributes.style ?? "", operation.styles),
        });
        break;
      }
      case "set_attributes": {
        const node = layerOf(layers, operation.nodeId);
        if (node?.type !== "element") break;
        inverse.unshift({
          type: "set_attributes",
          nodeId: node.id,
          attributes: Object.fromEntries(
            Object.keys(operation.attributes).map((key) => [key, node.attributes[key] ?? null]),
          ),
        });
        break;
      }
      case "set_frame_styles": {
        inverse.unshift({
          type: "set_frame_styles",
          styles: invertStylePatch(frame.style ?? "", operation.styles),
        });
        break;
      }
      case "move": {
        if (layerOf(layers, operation.nodeId))
          inverse.unshift({
            type: "move",
            nodeId: operation.nodeId,
            ...placementOf(layers, operation.nodeId),
          });
        break;
      }
      case "delete": {
        if (layerOf(layers, operation.nodeId))
          inverse.unshift({
            type: "insert_layers",
            ...placementOf(layers, operation.nodeId),
            layers: subtreeOf(layers, operation.nodeId),
          });
        break;
      }
      case "insert_html":
      case "insert_layers": {
        if (insertsInverted) break;
        insertsInverted = true;
        const created = new Set(createdNodeIds);
        // Remove only the inserted roots; their descendants go with them.
        for (const id of createdNodeIds) {
          const parent = parentOf(after.layers, id);
          if (!parent || !created.has(parent.id)) inverse.unshift({ type: "delete", nodeId: id });
        }
        break;
      }
    }
    if (
      tracking &&
      (operation.type === "move" ||
        operation.type === "delete" ||
        operation.type === "insert_layers")
    ) {
      try {
        layers = applyDesignLayerEdits(layers, [operation]);
      } catch {
        // The server may have merged the edit onto a newer tree than this client has seen.
        tracking = false;
      }
    }
  }
  return tracking ? inverse : orderLayerRestores(inverse);
}

/**
 * Redo replays inserts with their original IDs, so later undo entries that reference those
 * layers keep working.
 */
export function replayableEdit(
  operations: readonly DesignLayerEdit[],
  createdNodeIds: readonly string[],
  after: DesignFrame,
): DesignLayerEdit[] {
  if (!operations.some((operation) => operation.type === "insert_html")) return [...operations];
  // Layers inserted with their IDs replay as they are; the HTML imports' layers replay once.
  const withIds = new Set(
    operations.flatMap((operation) =>
      operation.type === "insert_layers" ? operation.layers.nodes.map((node) => node.id) : [],
    ),
  );
  const created = new Set(createdNodeIds.filter((id) => !withIds.has(id)));
  const explicitReplayed = new Set<string>();
  let replayed = false;
  return operations.flatMap((operation): DesignLayerEdit[] => {
    if (operation.type === "insert_layers") {
      for (const node of operation.layers.nodes) explicitReplayed.add(node.id);
    }
    if (operation.type !== "insert_html") return [operation];
    if (replayed) return [];
    replayed = true;
    const parents = new Set<string | null>();
    for (const id of created) {
      const parentId = parentOf(after.layers, id)?.id ?? null;
      if (!parentId || !created.has(parentId)) parents.add(parentId);
    }
    const inserts: DesignLayerEdit[] = [];
    // Recreate the last sibling first and skip anchors from explicit inserts that have yet to run.
    for (const parentId of parents) {
      const parent = parentId ? layerOf(after.layers, parentId) : null;
      const siblings = parent?.type === "element" ? parent.children : after.layers.roots;
      let beforeId: string | undefined;
      for (const id of siblings.toReversed()) {
        if (created.has(id)) {
          inserts.push({
            type: "insert_layers",
            parentId,
            ...(beforeId ? { beforeId } : {}),
            layers: subtreeOf(after.layers, id),
          });
        }
        if (!withIds.has(id) || explicitReplayed.has(id)) beforeId = id;
      }
    }
    return inserts;
  });
}

type PageState = Pick<CanvasPage, "frames" | "comments" | "exportSettings">;

/** The export rows of a page that `owned` claims, as a patch that puts them back. */
function exportRowsBack(
  page: Pick<CanvasPage, "exportSettings">,
  owned: (frameId: string, layerId: string | undefined) => boolean,
): CanvasChange[] {
  const settings = Object.entries(page.exportSettings ?? {}).flatMap(([key, entries]) => {
    const [, frameId, layerId] = key.split(":");
    return frameId && owned(frameId, layerId) ? [{ key, entries }] : [];
  });
  return settings.length ? [{ kind: "exports", settings }] : [];
}

/**
 * Frames that `remove` drops come back with the comment threads and export rows the server
 * deleted with them. The rows follow the frames, which they need to exist.
 */
function restoreRemovedFrames(page: PageState, removeIds: ReadonlySet<string>): CanvasChange[] {
  const frames = page.frames.filter((frame) => removeIds.has(frame.id));
  if (frames.length === 0) return [];
  const comments = page.comments.filter((thread) => removeIds.has(thread.frameId));
  // Restoring a missing frame appends it. A removed suffix already lands in the right order.
  const hasFollowingFrame = page.frames
    .slice(-frames.length)
    .some((frame) => !removeIds.has(frame.id));
  return [
    {
      kind: "restore",
      frames,
      removeFrameIds: [],
      ...(comments.length ? { comments } : {}),
    },
    ...(hasFollowingFrame
      ? [{ kind: "layout" as const, frames: [], order: page.frames.map((frame) => frame.id) }]
      : []),
    ...exportRowsBack(page, (frameId) => removeIds.has(frameId)),
  ];
}

/** Undo of a layout write: geometry, titles and flags back, removed frames restored whole. */
export function invertLayout(
  page: PageState,
  patches: readonly CanvasFrameLayoutPatch[],
  order?: readonly string[],
): CanvasChange[] {
  const removed = new Set(patches.filter((patch) => patch.remove).map((patch) => patch.id));
  if (removed.size > 0) return restoreRemovedFrames(page, removed);
  return [
    {
      kind: "layout",
      ...(order ? { order: page.frames.map((frame) => frame.id) } : {}),
      frames: patches.flatMap((patch) => {
        const frame = page.frames.find((item) => item.id === patch.id);
        if (!frame) return [];
        return [
          {
            id: frame.id,
            ...(patch.x !== undefined ? { x: frame.x } : {}),
            ...(patch.y !== undefined ? { y: frame.y } : {}),
            ...(patch.width !== undefined ? { width: frame.width } : {}),
            ...(patch.height !== undefined ? { height: frame.height } : {}),
            ...(patch.title !== undefined ? { title: frame.title } : {}),
            ...(patch.hidden !== undefined ? { hidden: frame.hidden === true } : {}),
            ...(patch.locked !== undefined ? { locked: frame.locked === true } : {}),
          },
        ];
      }),
    },
  ];
}

/** Undo of a frame restore: replaced frames back as they were, created frames removed. */
export function invertRestore(
  page: PageState,
  change: Extract<CanvasChange, { kind: "restore" }>,
): CanvasChange[] {
  const existing = new Set(page.frames.map((frame) => frame.id));
  const removed = new Set(change.removeFrameIds);
  const replaced = page.frames.filter(
    (frame) => !removed.has(frame.id) && change.frames.some((item) => item.id === frame.id),
  );
  const created = change.frames.filter((frame) => !existing.has(frame.id)).map((frame) => frame.id);
  return [
    ...(replaced.length || created.length
      ? [{ kind: "restore" as const, frames: replaced, removeFrameIds: created }]
      : []),
    ...restoreRemovedFrames(page, removed),
  ];
}

/**
 * Export rows of the layers an edit deletes (and their descendants). Editing keeps them, but
 * the next layout write drops rows of missing layers, so the undo of a delete puts them back.
 */
export function deletedLayerRows(
  page: Pick<CanvasPage, "exportSettings">,
  frame: DesignFrame,
  operations: readonly DesignLayerEdit[],
): CanvasChange[] {
  const deleted = new Set<string>();
  for (const operation of operations)
    if (operation.type === "delete")
      for (const node of subtreeOf(frame.layers, operation.nodeId).nodes) deleted.add(node.id);
  if (deleted.size === 0) return [];
  return exportRowsBack(
    page,
    (frameId, layerId) => frameId === frame.id && layerId !== undefined && deleted.has(layerId),
  );
}

export function invertExportSettings(
  page: Pick<CanvasPage, "exportSettings">,
  settings: readonly CanvasExportSettingsPatch[],
): CanvasChange {
  return {
    kind: "exports",
    settings: settings.map((patch) => ({
      key: patch.key,
      entries: page.exportSettings?.[patch.key] ?? null,
    })),
  };
}

const MAX_HISTORY = 200;

/**
 * A bounded linear history of one work: a new change clears redo. Listeners hear every change,
 * so controls can show whether there is anything to undo or redo.
 */
export class CanvasHistory {
  private past: CanvasHistoryEntry[] = [];
  private future: CanvasHistoryEntry[] = [];
  private listeners = new Set<() => void>();
  /** Calls `listener` after every change; returns the unsubscribe. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private changed() {
    for (const listener of this.listeners) listener();
  }
  push(entry: CanvasHistoryEntry) {
    this.past.push(entry);
    if (this.past.length > MAX_HISTORY) this.past.shift();
    this.future = [];
    this.changed();
  }
  takeUndo() {
    const entry = this.past.pop();
    if (entry) this.future.push(entry);
    this.changed();
    return entry;
  }
  takeRedo() {
    const entry = this.future.pop();
    if (entry) this.past.push(entry);
    this.changed();
    return entry;
  }
  /** Moves the newest redo entry back to undo (its undo did not happen), and vice versa. */
  returnUndo() {
    const entry = this.future.pop();
    if (entry) this.past.push(entry);
    this.changed();
  }
  returnRedo() {
    const entry = this.past.pop();
    if (entry) this.future.push(entry);
    this.changed();
  }
  /** A replay that could not be reverted either is dropped rather than retried forever. */
  discardLastRedo() {
    this.future.pop();
    this.changed();
  }
  discardLastUndo() {
    this.past.pop();
    this.changed();
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
}

/**
 * One editor's way into a work's history. Its groups (one gesture or command) collect only
 * that editor's steps, so another editor on the same work never lands inside them.
 */
export class CanvasHistoryRecorder {
  private depth = 0;
  private group: { pageId: string; steps: CanvasHistoryStep[] } | null = null;
  constructor(readonly history: CanvasHistory) {}
  record(pageId: string, step: CanvasHistoryStep) {
    if (this.depth === 0) return this.history.push({ pageId, steps: [step] });
    (this.group ??= { pageId, steps: [] }).steps.push(step);
  }
  open() {
    this.depth++;
  }
  /** Drops cancelled writes from the open group, keeping steps for other edits. */
  discard(matches: (step: CanvasHistoryStep) => boolean = () => true) {
    if (this.group) this.group.steps = this.group.steps.filter((step) => !matches(step));
  }
  close() {
    if (this.depth === 0 || --this.depth > 0) return;
    const group = this.group;
    this.group = null;
    if (group?.steps.length) this.history.push(group);
  }
}

export type CanvasReplayResult =
  | { status: "empty" }
  | { status: "done"; entry: CanvasHistoryEntry }
  | { status: "failed"; cause: unknown; reverted: boolean };

/**
 * The frames and layers an undo or redo of `entry` changes, for the canvas to bring them into
 * view: edited layers (or their frame when the edit removes them), frames moved, renamed,
 * flagged, restored or given export rows, and a selection put back.
 */
export function canvasHistoryTargets(
  entry: CanvasHistoryEntry,
  direction: "undo" | "redo",
): CanvasSelectionItem[] {
  const items = new Map<string, CanvasSelectionItem>();
  const add = (item: CanvasSelectionItem) => items.set(selectionKey(item), item);
  for (const step of entry.steps)
    for (const change of step[direction]) {
      if (change.kind === "selection") change.items.forEach(add);
      else if (change.kind === "layout")
        for (const patch of change.frames) add(frameItem(patch.id));
      else if (change.kind === "restore")
        for (const frame of change.frames) add(frameItem(frame.id));
      else if (change.kind === "exports")
        for (const { key } of change.settings) {
          const [kind, frameId, layerId] = key.split(":");
          if (frameId)
            add(kind === "layer" && layerId ? layerItem(frameId, layerId) : frameItem(frameId));
        }
      else {
        // Layers that are there once the change is made: inserted roots and changed layers.
        const ids = change.operations.flatMap((operation) =>
          operation.type === "insert_layers"
            ? operation.layers.roots
            : "nodeId" in operation && operation.type !== "delete"
              ? [operation.nodeId]
              : [],
        );
        if (ids.length === 0) add(frameItem(change.frameId));
        for (const id of ids) add(layerItem(change.frameId, id));
      }
    }
  return [...items.values()];
}

const frameItem = (frameId: string): CanvasSelectionItem => ({ kind: "frame", frameId });
const layerItem = (frameId: string, layerId: string): CanvasSelectionItem => ({
  kind: "layer",
  frameId,
  layerId,
});

/**
 * Undoes or redoes one entry. When a change fails part-way, every step it touched is put
 * back the other way, so the document never keeps half an undo; the entry then stays where
 * it was, to be retried. Only when that revert fails too is the entry dropped.
 */
export async function replayCanvasHistory(
  history: CanvasHistory,
  direction: "undo" | "redo",
  apply: (change: CanvasChange, pageId: string) => Promise<unknown>,
): Promise<CanvasReplayResult> {
  const entry = direction === "undo" ? history.takeUndo() : history.takeRedo();
  if (!entry) return { status: "empty" };
  const steps = direction === "undo" ? entry.steps.toReversed() : entry.steps;
  const touched: CanvasHistoryStep[] = [];
  try {
    for (const step of steps) {
      let started = false;
      for (const change of step[direction]) {
        await apply(change, entry.pageId);
        if (!started) touched.push(step);
        started = true;
      }
    }
    return { status: "done", entry };
  } catch (cause) {
    const back = direction === "undo" ? "redo" : "undo";
    try {
      for (const step of touched.toReversed())
        for (const change of step[back]) await apply(change, entry.pageId);
    } catch {
      if (direction === "undo") history.discardLastRedo();
      else history.discardLastUndo();
      return { status: "failed", cause, reverted: false };
    }
    if (direction === "undo") history.returnUndo();
    else history.returnRedo();
    return { status: "failed", cause, reverted: true };
  }
}

/** Unused histories are kept this long, so switching the pane to the full layout keeps one. */
export const CANVAS_HISTORY_GRACE_MS = 60_000;

const histories = new Map<
  string,
  { history: CanvasHistory; holders: number; drop: ReturnType<typeof setTimeout> | undefined }
>();

/** The undo history of a work, shared by every editor open on it in this window. */
export function canvasHistoryFor(workId: string): CanvasHistory {
  let held = histories.get(workId);
  if (!held)
    histories.set(workId, (held = { history: new CanvasHistory(), holders: 0, drop: undefined }));
  return held.history;
}

/** Keeps a work's history while an editor shows it; it is forgotten after the last one goes. */
export function holdCanvasHistory(workId: string): () => void {
  canvasHistoryFor(workId);
  const held = histories.get(workId)!;
  clearTimeout(held.drop);
  held.drop = undefined;
  held.holders++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--held.holders > 0) return;
    held.drop = setTimeout(() => {
      if (histories.get(workId) === held && held.holders === 0) histories.delete(workId);
    }, CANVAS_HISTORY_GRACE_MS);
  };
}
