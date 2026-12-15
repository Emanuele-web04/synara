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

export type CanvasChange =
  | { kind: "edit"; frameId: string; operations: readonly DesignLayerEdit[] }
  | { kind: "selection"; items: readonly CanvasSelectionItem[] }
  | {
      kind: "layout";
      frames: readonly CanvasFrameLayoutPatch[];
      order?: readonly string[];
    }
  | {
      kind: "restore";
      frames: readonly DesignFrame[];
      removeFrameIds: readonly string[];
      comments?: readonly CanvasCommentThread[];
    }
  | { kind: "exports"; settings: readonly CanvasExportSettingsPatch[] };

export type CanvasExportSettingsPatch = {
  key: string;
  entries: readonly CanvasExportEntry[] | null;
};

export type CanvasHistoryStep = {
  undo: readonly CanvasChange[];
  redo: readonly CanvasChange[];
};

export type CanvasHistoryEntry = {
  pageId: string;
  steps: readonly CanvasHistoryStep[];
};

const parentOf = (tree: DesignLayerTree, id: string) => {
  for (const node of tree.nodes)
    if (node.type === "element" && node.children.includes(id)) return node;
  return null;
};

export function placementOf(tree: DesignLayerTree, id: string) {
  const parent = parentOf(tree, id);
  const siblings = parent?.children ?? tree.roots;
  const next = siblings[siblings.indexOf(id) + 1];
  return { parentId: parent?.id ?? null, ...(next ? { beforeId: next } : {}) };
}

export const subtreeOf = designLayerSubtree;

const layerOf = (tree: DesignLayerTree, id: string) => tree.nodes.find((node) => node.id === id);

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

export function invertEdit(
  frame: DesignFrame,
  operations: readonly DesignLayerEdit[],
  createdNodeIds: readonly string[],
  after: DesignFrame,
): DesignLayerEdit[] {
  const inverse: DesignLayerEdit[] = [];
  let layers = frame.layers;
  let tracking =
    operations.some((operation) => operation.type === "move") &&
    operations.some((operation) => operation.type === "delete");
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
        tracking = false;
      }
    }
  }
  return tracking ? inverse : orderLayerRestores(inverse);
}

/** Redo replays inserts with their original IDs so later undo entries that reference those layers keep working. */
export function replayableEdit(
  operations: readonly DesignLayerEdit[],
  createdNodeIds: readonly string[],
  after: DesignFrame,
): DesignLayerEdit[] {
  if (!operations.some((operation) => operation.type === "insert_html")) return [...operations];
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

function restoreRemovedFrames(page: PageState, removeIds: ReadonlySet<string>): CanvasChange[] {
  const frames = page.frames.filter((frame) => removeIds.has(frame.id));
  if (frames.length === 0) return [];
  const comments = page.comments.filter((thread) => removeIds.has(thread.frameId));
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

/** Editing keeps export rows, but the next layout write drops rows of missing layers, so undoing a delete restores them. */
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

export class CanvasHistory {
  private past: CanvasHistoryEntry[] = [];
  private future: CanvasHistoryEntry[] = [];
  private listeners = new Set<() => void>();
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

export const CANVAS_HISTORY_GRACE_MS = 60_000;

const histories = new Map<
  string,
  { history: CanvasHistory; holders: number; drop: ReturnType<typeof setTimeout> | undefined }
>();

export function canvasHistoryFor(workId: string): CanvasHistory {
  let held = histories.get(workId);
  if (!held)
    histories.set(workId, (held = { history: new CanvasHistory(), holders: 0, drop: undefined }));
  return held.history;
}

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
