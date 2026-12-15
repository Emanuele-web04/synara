import type {
  CanvasFrameLayoutPatch,
  CanvasCopyAssetsInput,
  CanvasCopyAssetsResult,
  CanvasImportImageInput,
  CanvasWorkCover,
  DesignFrame,
  DesignLayerEdit,
} from "@synara/contracts";
import {
  DESIGN_FRAME_MAX_HEIGHT,
  DESIGN_FRAME_MAX_WIDTH,
  DESIGN_FRAME_MIN_SIZE,
} from "@synara/contracts";
import { declaredStyles } from "@synara/shared/designCanvasLayers";
import {
  designTextEditOperations,
  designTextRangeSpans,
  designTextRuns,
  styleDesignTextRuns,
} from "@synara/shared/designCanvasText";
import type { CanvasSelectionItem } from "../canvasStores";
import { selectionKey } from "../canvasStores";
import {
  canvasId,
  copyFrames,
  copyLayers,
  layersHtml,
  prepareCanvasImage,
  writeClipboard,
} from "./canvasClipboard";
import type { CanvasEditorApi } from "./CanvasEditorContext";
import { placementOf, subtreeOf } from "./canvasHistory";
import { isFreePositioned, positionedOffset, type Point, type WorldRect } from "./canvasMeasure";
import type {
  CanvasArrangeMode,
  CanvasTextAlign,
  CanvasTextFormat,
  CanvasTextStep,
} from "./canvasShortcuts";
import { isTextFormatOn, textFormatPatch } from "./canvasTextEdit";
import {
  elementChildren,
  frameAtPoint,
  isLayerItem,
  isLayerLocked,
  isTextOnly,
  preorderLayers,
  LAYER_HIDDEN_ATTRIBUTE,
  LAYER_LOCKED_ATTRIBUTE,
  LAYER_NAME_ATTRIBUTE,
  layerFlag,
  layerSiblings,
  parentSelection,
  topLayers,
  type LayerItem,
} from "./canvasSelection";

const FRAME_GAP = 80;
const IMAGE_MAX_SIDE = 800;

const clampSize = (value: number, max: number) =>
  Math.round(Math.max(DESIGN_FRAME_MIN_SIZE, Math.min(max, value)));

function layersByFrame(items: readonly CanvasSelectionItem[]) {
  const byFrame = new Map<string, string[]>();
  for (const item of items) {
    if (!isLayerItem(item)) continue;
    const list = byFrame.get(item.frameId) ?? [];
    list.push(item.layerId);
    byFrame.set(item.frameId, list);
  }
  return byFrame;
}

export function arrangedOrder(
  siblings: readonly string[],
  selected: ReadonlySet<string>,
  mode: CanvasArrangeMode,
): string[] {
  const order = [...siblings];
  const picked = order.filter((id) => selected.has(id));
  const rest = order.filter((id) => !selected.has(id));
  if (mode === "front") return [...rest, ...picked];
  if (mode === "back") return [...picked, ...rest];
  const swap = (at: number, other: number) => {
    [order[at], order[other]] = [order[other]!, order[at]!];
  };
  if (mode === "forward") {
    for (let at = order.length - 2; at >= 0; at--)
      if (selected.has(order[at]!) && !selected.has(order[at + 1]!)) swap(at, at + 1);
  } else {
    for (let at = 1; at < order.length; at++)
      if (selected.has(order[at]!) && !selected.has(order[at - 1]!)) swap(at, at - 1);
  }
  return order;
}

function movesToward(
  siblings: readonly string[],
  order: readonly string[],
  selected: ReadonlySet<string>,
) {
  if (order.every((id, at) => siblings[at] === id)) return [];
  const moves: { nodeId: string; beforeId: string | undefined }[] = [];
  for (let at = order.length - 1; at >= 0; at--)
    if (selected.has(order[at]!)) moves.push({ nodeId: order[at]!, beforeId: order[at + 1] });
  return moves;
}

export type CanvasCommandOptions = {
  frameTitle: (number: number) => string;
  importImage: (input: CanvasImportImageInput) => Promise<unknown>;
  copyAssets: (input: CanvasCopyAssetsInput) => Promise<CanvasCopyAssetsResult>;
  fail: (cause: unknown) => void;
  saveCover?: ((cover: CanvasWorkCover | null) => Promise<unknown>) | undefined;
  imageJob?: ((job: () => Promise<void>) => Promise<unknown>) | undefined;
};

let copiedStyle: string | null = null;

function withFreshIds(tree: ReturnType<typeof subtreeOf>): ReturnType<typeof subtreeOf> {
  const ids = new Map(tree.nodes.map((node) => [node.id, canvasId("l")]));
  return {
    roots: tree.roots.map((id) => ids.get(id)!),
    nodes: tree.nodes.map((node) =>
      node.type === "element"
        ? { ...node, id: ids.get(node.id)!, children: node.children.map((id) => ids.get(id)!) }
        : { ...node, id: ids.get(node.id)! },
    ),
  };
}

export const reachableFrames = (frames: readonly DesignFrame[]) =>
  frames.filter((frame) => frame.hidden !== true && frame.locked !== true);

export function makeCanvasCommands(
  getEditor: () => CanvasEditorApi,
  options: CanvasCommandOptions,
) {
  const writable = () => !getEditor().readOnly;
  const elementFlag = (item: LayerItem, name: string) =>
    layerFlag(getEditor().layers(item.frameId), item.layerId, name);
  const isLocked = (item: CanvasSelectionItem) => {
    const editor = getEditor();
    return (
      editor.frame(item.frameId)?.locked === true ||
      (item.kind === "layer" && isLayerLocked(editor.layers(item.frameId), item.layerId))
    );
  };

  const remove = (items = getEditor().selection) => {
    const editor = getEditor();
    const selection = items.filter((item) => !isLocked(item));
    return editor.batch(async () => {
      if (editor.readOnly || selection.length === 0) return;
      const frameIds = selection
        .filter((item) => item.kind === "frame")
        .map((item) => item.frameId);
      if (frameIds.length)
        await editor.run({ kind: "layout", frames: frameIds.map((id) => ({ id, remove: true })) });
      const removedFrames = new Set(frameIds);
      for (const [frameId, ids] of layersByFrame(selection)) {
        if (removedFrames.has(frameId)) continue;
        await editor.run({
          kind: "edit",
          frameId,
          operations: topLayers(editor.layers(frameId), ids).map(
            (nodeId): DesignLayerEdit => ({ type: "delete", nodeId }),
          ),
        });
      }
      editor.select([]);
    });
  };

  const duplicate = () => {
    const editor = getEditor();
    const { selection } = editor;
    return editor.batch(async () => {
      if (editor.readOnly || selection.length === 0) return;
      const created: CanvasSelectionItem[] = [];
      for (const item of selection) {
        const frame = editor.frame(item.frameId);
        if (!frame) continue;
        if (item.kind === "frame") {
          const id = canvasId("frame");
          await editor.run({
            kind: "restore",
            frames: [
              {
                ...structuredClone(frame),
                id,
                title: `${frame.title} copy`,
                x: frame.x + frame.width + FRAME_GAP,
                revision: 1,
              },
            ],
            removeFrameIds: [],
          });
          created.push({ kind: "frame", frameId: id });
        } else {
          const result = await editor.run({
            kind: "edit",
            frameId: frame.id,
            operations: [
              {
                type: "insert_html",
                ...placementOf(frame.layers, item.layerId),
                html: layersHtml(frame, [item.layerId]),
              },
            ],
          });
          const layerId = result?.createdNodeIds[0];
          if (layerId) created.push({ kind: "layer", frameId: frame.id, layerId });
        }
      }
      if (created.length) editor.select(created);
    });
  };

  const copy = async (editor = getEditor()): Promise<readonly CanvasSelectionItem[]> => {
    const { selection } = editor;
    const frames = selection
      .filter((item) => item.kind === "frame")
      .map((item) => editor.frame(item.frameId))
      .filter((frame): frame is DesignFrame => frame !== undefined);
    if (frames.length) {
      if (!(await writeClipboard(copyFrames(frames, editor.work)))) return [];
      return frames.map((frame) => ({ kind: "frame", frameId: frame.id }));
    }
    const groups = [...layersByFrame(selection)].flatMap(([frameId, ids]) => {
      const frame = editor.frame(frameId);
      const layerIds = topLayers(editor.layers(frameId), ids);
      return frame && layerIds.length ? [{ frame, layerIds }] : [];
    });
    if (!groups.length || !(await writeClipboard(copyLayers(groups, editor.work)))) return [];
    return groups.flatMap(({ frame, layerIds }) =>
      layerIds.map((layerId) => ({ kind: "layer", frameId: frame.id, layerId })),
    );
  };

  const arrangeItems = (items: readonly LayerItem[], mode: CanvasArrangeMode) => {
    const editor = getEditor();
    return editor.batch(async () => {
      if (editor.readOnly) return;
      const groups = new Map<
        string,
        { frameId: string; parentId: string | null; ids: Set<string> }
      >();
      for (const item of items) {
        const index = editor.layers(item.frameId);
        const frame = editor.frame(item.frameId);
        if (!index || !frame) continue;
        const { parentId } = layerSiblings(index, frame.layers.roots, item.layerId);
        const key = `${item.frameId}/${parentId ?? ""}`;
        const group = groups.get(key) ?? { frameId: item.frameId, parentId, ids: new Set() };
        group.ids.add(item.layerId);
        groups.set(key, group);
      }
      for (const { frameId, parentId, ids } of groups.values()) {
        const index = editor.layers(frameId)!;
        const frame = editor.frame(frameId)!;
        const { siblings } = layerSiblings(index, frame.layers.roots, [...ids][0]!);
        for (const move of movesToward(siblings, arrangedOrder(siblings, ids, mode), ids))
          await editor.run({
            kind: "edit",
            frameId,
            operations: [
              {
                type: "move",
                nodeId: move.nodeId,
                parentId,
                ...(move.beforeId ? { beforeId: move.beforeId } : {}),
              },
            ],
          });
      }
    });
  };

  const arrange = (mode: CanvasArrangeMode) =>
    arrangeItems(getEditor().selection.filter(isLayerItem), mode);

  /** Key repeats arrive before the previous nudge is saved and rendered, so they continue from here. */
  const nudgeTargets = new Map<string, Point>();
  let nudgesInFlight = 0;

  const nudge = (dx: number, dy: number) => {
    const editor = getEditor();
    const { selection } = editor;
    nudgesInFlight++;
    return editor
      .batch(async () => {
        if (editor.readOnly) return;
        const framePatches: CanvasFrameLayoutPatch[] = [];
        for (const item of selection) {
          const key = selectionKey(item);
          if (isLocked(item)) continue;
          if (item.kind === "frame") {
            const frame = editor.frame(item.frameId);
            if (!frame) continue;
            const from = nudgeTargets.get(key) ?? { x: frame.x, y: frame.y };
            const to = { x: from.x + dx, y: from.y + dy };
            nudgeTargets.set(key, to);
            framePatches.push({ id: frame.id, ...to });
            continue;
          }
          const element = editor.elementFor(item);
          if (!element) continue;
          if (isFreePositioned(element)) {
            const from = nudgeTargets.get(key) ?? positionedOffset(element);
            const to = { x: from.x + dx, y: from.y + dy };
            nudgeTargets.set(key, to);
            await editor.commitStyles([item], { left: `${to.x}px`, top: `${to.y}px` });
            continue;
          }
          const parent = element.parentElement;
          const style = parent ? getComputedStyle(parent) : null;
          const row =
            style?.display.includes("flex") === true && style.flexDirection.startsWith("row");
          const delta = row ? dx : dy;
          if (delta === 0) continue;
          const reversed = style?.flexDirection.endsWith("reverse") === true;
          await arrangeItems([item], delta > 0 !== reversed ? "forward" : "backward");
        }
        if (framePatches.length) await editor.run({ kind: "layout", frames: framePatches });
      })
      .finally(() => {
        if (--nudgesInFlight === 0)
          requestAnimationFrame(() => {
            if (nudgesInFlight === 0) nudgeTargets.clear();
          });
      });
  };

  const wrap = (style = "display:flex;flex-direction:column") => {
    const editor = getEditor();
    const selection = editor.selection.filter((item) => !isLocked(item));
    return editor.batch(async () => {
      if (editor.readOnly) return;
      const layers = selection.filter(isLayerItem);
      const first = layers[0];
      const frame = first ? editor.frame(first.frameId) : undefined;
      const index = first ? editor.layers(first.frameId) : undefined;
      if (!first || !frame || !index) return;
      const { parentId, siblings } = layerSiblings(index, frame.layers.roots, first.layerId);
      const ids = siblings.filter((id) =>
        layers.some((item) => item.frameId === first.frameId && item.layerId === id),
      );
      if (ids.length === 0) return;
      const created = await editor.run({
        kind: "edit",
        frameId: first.frameId,
        operations: [
          {
            type: "insert_html",
            parentId,
            beforeId: ids[0]!,
            html: `<div style="${style}"></div>`,
          },
        ],
      });
      const wrapper = created?.createdNodeIds[0];
      if (!wrapper) return;
      await editor.run({
        kind: "edit",
        frameId: first.frameId,
        operations: ids.map(
          (nodeId): DesignLayerEdit => ({ type: "move", nodeId, parentId: wrapper }),
        ),
      });
      editor.select([{ kind: "layer", frameId: first.frameId, layerId: wrapper }]);
    });
  };

  const ungroup = () => {
    const editor = getEditor();
    const { selection } = editor;
    return editor.batch(async () => {
      if (editor.readOnly) return;
      const next: CanvasSelectionItem[] = [];
      for (const item of selection.filter(isLayerItem)) {
        const frame = editor.frame(item.frameId);
        const index = editor.layers(item.frameId);
        const node = index?.nodes.get(item.layerId);
        if (!frame || !index || node?.type !== "element" || node.children.length === 0) continue;
        const { parentId } = layerSiblings(index, frame.layers.roots, item.layerId);
        await editor.run({
          kind: "edit",
          frameId: item.frameId,
          operations: [
            ...node.children.map(
              (nodeId): DesignLayerEdit => ({
                type: "move",
                nodeId,
                parentId,
                beforeId: item.layerId,
              }),
            ),
            { type: "delete", nodeId: item.layerId },
          ],
        });
        for (const id of node.children)
          if (index.nodes.get(id)?.type === "element")
            next.push({ kind: "layer", frameId: item.frameId, layerId: id });
      }
      if (next.length) editor.select(next);
    });
  };

  const removeFlex = () => {
    const editor = getEditor();
    const flexed = editor.selection.filter((item) => {
      if (isLocked(item)) return false;
      const element = editor.elementFor(item);
      return element !== null && getComputedStyle(element).display.includes("flex");
    });
    return editor.commitStyles(flexed, {
      display: null,
      "flex-direction": null,
      "flex-wrap": null,
      "justify-content": null,
      "align-items": null,
      gap: null,
      "row-gap": null,
      "column-gap": null,
    });
  };

  const clips = (items = getEditor().selection) => {
    const editor = getEditor();
    return (
      items.length > 0 &&
      items.every((item) => {
        const element = editor.elementFor(item);
        const style = element ? getComputedStyle(element) : null;
        return style !== null && (style.overflowX !== "visible" || style.overflowY !== "visible");
      })
    );
  };
  const toggleClip = () => {
    const editor = getEditor();
    const editable = editor.selection.filter((item) => !isLocked(item));
    return editor.commitStyles(
      editable,
      clips(editable)
        ? { overflow: null, "overflow-x": null, "overflow-y": null }
        : { "overflow-x": null, "overflow-y": null, overflow: "hidden" },
    );
  };

  const setOpacity = (percent: number) => {
    const editor = getEditor();
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    return editor.commitStyles(
      editor.selection.filter((item) => !isLocked(item)),
      {
        opacity: value === 100 ? null : String(value / 100),
      },
    );
  };

  const textTargets = (): LayerItem[] => {
    const editor = getEditor();
    const targets = new Map<string, LayerItem>();
    for (const item of editor.selection) {
      if (isLocked(item)) continue;
      const index = editor.layers(item.frameId);
      const frame = editor.frame(item.frameId);
      if (!index || !frame) continue;
      const scope =
        item.kind === "frame"
          ? preorderLayers(index, frame.layers.roots)
          : preorderLayers(index, [item.layerId]);
      for (const layerId of scope)
        if (isTextOnly(index, layerId) && !isLayerLocked(index, layerId))
          targets.set(`${item.frameId}/${layerId}`, {
            kind: "layer",
            frameId: item.frameId,
            layerId,
          });
    }
    return [...targets.values()];
  };

  const alignText = (align: CanvasTextAlign) =>
    getEditor().commitStyles(textTargets(), { "text-align": align });

  const formatText = (format: CanvasTextFormat) => {
    const editor = getEditor();
    const blocks = textTargets().flatMap((item) => {
      const element = editor.elementFor(item);
      const frame = editor.frame(item.frameId);
      if (!(element instanceof HTMLElement) || !frame) return [];
      const nodes = new Map(frame.layers.nodes.map((node) => [node.id, node]));
      const node = nodes.get(item.layerId);
      const ownText =
        node?.type === "element" &&
        node.children.some((id) => {
          const child = nodes.get(id);
          return child?.type === "text" && child.text.trim() !== "";
        });
      const ranges = designTextRangeSpans(nodes, item.layerId).flatMap((layerId) => {
        const span = editor.elementFor({ ...item, layerId });
        return span instanceof HTMLElement && span.textContent?.trim() ? [span] : [];
      });
      const owners = ownText || ranges.length === 0 ? [element, ...ranges] : ranges;
      return [{ item, element, nodes, owners }];
    });
    if (blocks.length === 0) return Promise.resolve();
    const on = blocks.every((block) =>
      block.owners.every((owner) => isTextFormatOn(format, owner, block.element)),
    );
    const byFrame = new Map<string, DesignLayerEdit[]>();
    for (const { item, element, nodes } of blocks) {
      const patch = textFormatPatch(format, on, false, element);
      const cleared = Object.fromEntries(Object.keys(patch).map((property) => [property, null]));
      const ranges = designTextEditOperations(
        nodes,
        item.layerId,
        styleDesignTextRuns(designTextRuns(nodes, item.layerId), cleared),
        () => canvasId("layer"),
      );
      const operations = byFrame.get(item.frameId) ?? [];
      operations.push(
        { type: "set_styles", nodeId: item.layerId, styles: { ...patch } },
        ...(ranges ?? []),
      );
      byFrame.set(item.frameId, operations);
    }
    return editor.batch(async () => {
      for (const [frameId, operations] of byFrame)
        await editor.run({ kind: "edit", frameId, operations });
    });
  };

  const stepText = (step: CanvasTextStep, direction: 1 | -1) => {
    const editor = getEditor();
    return editor.batch(async () => {
      for (const item of textTargets()) {
        const element = editor.elementFor(item);
        if (!element) continue;
        const style = getComputedStyle(element);
        const size = Number.parseFloat(style.fontSize) || 16;
        const patch =
          step === "size"
            ? { "font-size": `${Math.max(1, Math.round(size) + direction)}px` }
            : step === "weight"
              ? {
                  "font-weight": String(
                    Math.max(
                      100,
                      Math.min(
                        900,
                        (Math.round((Number(style.fontWeight) || 400) / 100) + direction) * 100,
                      ),
                    ),
                  ),
                }
              : step === "line-height"
                ? {
                    "line-height": `${Math.max(1, Math.round(Number.parseFloat(style.lineHeight) || size * 1.2) + direction)}px`,
                  }
                : {
                    "letter-spacing": `${Math.round(((Number.parseFloat(style.letterSpacing) || 0) + direction * 0.5) * 10) / 10}px`,
                  };
        await editor.commitStyles([item], patch);
      }
    });
  };

  const stepFrame = (step: 1 | -1) => {
    const editor = getEditor();
    const frames = reachableFrames(editor.page.frames);
    if (frames.length === 0) return null;
    const current = editor.selection[0]?.frameId;
    const at = frames.findIndex((frame) => frame.id === current);
    const next =
      frames[
        at < 0 ? (step > 0 ? 0 : frames.length - 1) : (at + step + frames.length) % frames.length
      ]!;
    editor.select([{ kind: "frame", frameId: next.id }]);
    return next;
  };

  const unlockAll = () => {
    const editor = getEditor();
    return editor.batch(async () => {
      if (editor.readOnly) return;
      for (const frame of editor.page.frames) {
        const index = editor.layers(frame.id);
        if (!index) continue;
        const locked = [...index.nodes.keys()].filter((id) =>
          layerFlag(index, id, LAYER_LOCKED_ATTRIBUTE),
        );
        if (locked.length)
          await editor.run({
            kind: "edit",
            frameId: frame.id,
            operations: locked.map(
              (nodeId): DesignLayerEdit => ({
                type: "set_attributes",
                nodeId,
                attributes: { [LAYER_LOCKED_ATTRIBUTE]: null },
              }),
            ),
          });
      }
    });
  };

  const addFlex = () => {
    const editor = getEditor();
    const editable = editor.selection.filter((item) => !isLocked(item));
    if (editable.filter(isLayerItem).length > 1) return wrap();
    return editor.commitStyles(editable, { display: "flex", "flex-direction": "column" });
  };

  const styleOf = (item: CanvasSelectionItem) => {
    const editor = getEditor();
    if (item.kind === "frame") return editor.frame(item.frameId)?.style ?? "";
    const node = editor.layers(item.frameId)?.nodes.get(item.layerId);
    return node?.type === "element" ? (node.attributes.style ?? "") : "";
  };

  const copyStyles = () => {
    const first = getEditor().selection[0];
    if (first) copiedStyle = styleOf(first);
  };
  const pasteStyles = () => {
    const editor = getEditor();
    return editor.batch(async () => {
      if (editor.readOnly || copiedStyle === null) return;
      const copied = declaredStyles(copiedStyle);
      for (const item of editor.selection) {
        if (isLocked(item)) continue;
        const patch: Record<string, string | null> = Object.fromEntries(copied);
        for (const key of declaredStyles(styleOf(item)).keys())
          if (!copied.has(key)) patch[key] = null;
        await editor.commitStyles([item], patch);
      }
    });
  };

  const setFlag = (items: readonly LayerItem[], name: string, on: boolean) => {
    const editor = getEditor();
    return editor.batch(async () => {
      if (editor.readOnly) return;
      for (const [frameId, ids] of layersByFrame(items))
        await editor.run({
          kind: "edit",
          frameId,
          operations: ids.map(
            (nodeId): DesignLayerEdit => ({
              type: "set_attributes",
              nodeId,
              attributes: { [name]: on ? "true" : null },
            }),
          ),
        });
    });
  };
  const toggleFlag = (name: string) => {
    const layers = getEditor().selection.filter(isLayerItem);
    return setFlag(layers, name, !layers.every((item) => elementFlag(item, name)));
  };

  const selectParent = () => {
    const editor = getEditor();
    const first = editor.selection[0];
    if (!first || first.kind === "frame") return;
    const parent = parentSelection(editor.layers(first.frameId), first);
    if (parent) editor.select([parent]);
  };

  const selectChildren = () => {
    const editor = getEditor();
    const first = editor.selection[0];
    if (!first) return;
    const roots = editor.frame(first.frameId)?.layers.roots ?? [];
    const index = editor.layers(first.frameId);
    const children = elementChildren(index, roots, first).filter((id) => !isLayerLocked(index, id));
    if (children.length)
      editor.select(
        children.map((layerId) => ({ kind: "layer", frameId: first.frameId, layerId })),
      );
  };

  const selectSiblings = () => {
    const editor = getEditor();
    const first = editor.selection[0];
    const index = first ? editor.layers(first.frameId) : undefined;
    const frame = first ? editor.frame(first.frameId) : undefined;
    if (first?.kind === "layer" && index && frame) {
      const { siblings } = layerSiblings(index, frame.layers.roots, first.layerId);
      editor.select(
        siblings
          .filter((id) => index.nodes.get(id)?.type === "element" && !isLayerLocked(index, id))
          .map((layerId) => ({ kind: "layer", frameId: first.frameId, layerId })),
      );
    } else
      editor.select(
        reachableFrames(editor.page.frames).map((item) => ({ kind: "frame", frameId: item.id })),
      );
  };

  const selectOthers = () => {
    const editor = getEditor();
    const { selection } = editor;
    const first = selection[0];
    if (!first) return;
    const chosen = new Set(selection.map(selectionKey));
    if (first.kind === "frame") {
      editor.select(
        reachableFrames(editor.page.frames)
          .map((frame): CanvasSelectionItem => ({ kind: "frame", frameId: frame.id }))
          .filter((item) => !chosen.has(selectionKey(item))),
      );
      return;
    }
    const index = editor.layers(first.frameId);
    const frame = editor.frame(first.frameId);
    if (!index || !frame) return;
    const { siblings } = layerSiblings(index, frame.layers.roots, first.layerId);
    editor.select(
      siblings
        .filter((id) => index.nodes.get(id)?.type === "element" && !isLayerLocked(index, id))
        .map((layerId): CanvasSelectionItem => ({ kind: "layer", frameId: first.frameId, layerId }))
        .filter((item) => !chosen.has(selectionKey(item))),
    );
  };

  const cycleSibling = (step: 1 | -1) => {
    const editor = getEditor();
    const item = editor.selection[0];
    const index = item ? editor.layers(item.frameId) : undefined;
    const frame = item ? editor.frame(item.frameId) : undefined;
    if (item?.kind !== "layer" || !index || !frame) return;
    const siblings = layerSiblings(index, frame.layers.roots, item.layerId).siblings.filter(
      (id) => index.nodes.get(id)?.type === "element" && !isLayerLocked(index, id),
    );
    const at = siblings.indexOf(item.layerId);
    const next = siblings[(at + step + siblings.length) % siblings.length];
    if (next) editor.select([{ kind: "layer", frameId: item.frameId, layerId: next }]);
  };

  const moveLayers = (
    sources: readonly LayerItem[],
    target: { frameId: string; parentId: string | null; beforeId?: string | undefined },
  ) => {
    const editor = getEditor();
    return editor.batch(async () => {
      if (editor.readOnly || sources.length === 0) return;
      const moved: LayerItem[] = [];
      const local = sources.filter((item) => item.frameId === target.frameId);
      if (local.length)
        await editor.run({
          kind: "edit",
          frameId: target.frameId,
          operations: local.map(
            (item): DesignLayerEdit => ({
              type: "move",
              nodeId: item.layerId,
              parentId: target.parentId,
              ...(target.beforeId ? { beforeId: target.beforeId } : {}),
            }),
          ),
        });
      moved.push(...local);
      const destination = editor.frame(target.frameId);
      const remote = sources.filter((item) => item.frameId !== target.frameId);
      if (destination && remote.length) {
        const taken = new Set(destination.layers.nodes.map((node) => node.id));
        const inserts: DesignLayerEdit[] = [];
        for (const item of remote) {
          const source = editor.frame(item.frameId);
          if (!source) continue;
          let tree = subtreeOf(source.layers, item.layerId);
          if (tree.nodes.some((node) => taken.has(node.id))) tree = withFreshIds(tree);
          for (const node of tree.nodes) taken.add(node.id);
          inserts.push({
            type: "insert_layers",
            parentId: target.parentId,
            ...(target.beforeId ? { beforeId: target.beforeId } : {}),
            layers: tree,
          });
          moved.push({ kind: "layer", frameId: target.frameId, layerId: tree.roots[0]! });
        }
        // Into the new frame first, so a refused insert loses nothing.
        if (!(await editor.run({ kind: "edit", frameId: target.frameId, operations: inserts })))
          return;
        for (const [frameId, ids] of layersByFrame(remote))
          await editor.run({
            kind: "edit",
            frameId,
            operations: ids.map((nodeId): DesignLayerEdit => ({ type: "delete", nodeId })),
          });
      }
      editor.select(moved);
    });
  };

  const orderFrames = (order: readonly string[]) =>
    getEditor().run({ kind: "layout", frames: [], order });

  const insertIntoFrame = async (
    frameId: string,
    html: string,
    {
      parentId = null,
      beforeId,
      select = false,
    }: { parentId?: string | null; beforeId?: string; select?: boolean } = {},
  ) => {
    const editor = getEditor();
    const result = await editor.run({
      kind: "edit",
      frameId,
      operations: [{ type: "insert_html", parentId, ...(beforeId ? { beforeId } : {}), html }],
    });
    const created = result?.createdNodeIds[0];
    if (created && select) getEditor().select([{ kind: "layer", frameId, layerId: created }]);
    return result && created ? { layerId: created, work: result.work } : null;
  };

  const createFrame = (rect: WorldRect, html = "") => {
    const editor = getEditor();
    return editor.batch(async () => {
      const id = canvasId("frame");
      const frame: DesignFrame = {
        id,
        title: options.frameTitle(editor.page.frames.length + 1),
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: clampSize(rect.width, DESIGN_FRAME_MAX_WIDTH),
        height: clampSize(rect.height, DESIGN_FRAME_MAX_HEIGHT),
        revision: 1,
        style: "background:#ffffff",
        layers: { roots: [], nodes: [] },
      };
      const created = await editor.run({ kind: "restore", frames: [frame], removeFrameIds: [] });
      if (!created) return null;
      const content = html ? await insertIntoFrame(id, html) : null;
      getEditor().select([{ kind: "frame", frameId: id }]);
      return { frameId: id, content };
    });
  };

  const importImageAsset = async (file: File): Promise<string | null> => {
    const editor = getEditor();
    if (editor.readOnly) return null;
    try {
      const image = await prepareCanvasImage(file, editor.work.id);
      await options.importImage(image.input);
      return image.input.assetId;
    } catch (cause) {
      options.fail(cause);
      return null;
    }
  };

  const placeImage = async (file: File, at: Point | null, center: Point) => {
    const editor = getEditor();
    if (editor.readOnly) return;
    const job = () => insertImage(file, at, center);
    if (options.imageJob) return void (await options.imageJob(job));
    try {
      await job();
    } catch (cause) {
      options.fail(cause);
    }
  };

  const insertImage = async (file: File, at: Point | null, center: Point) => {
    const image = await prepareCanvasImage(file, getEditor().work.id);
    await options.importImage(image.input);
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(image.width, image.height));
    const width = Math.round(image.width * scale);
    const height = Math.round(image.height * scale);
    const alt = image.input.name.replaceAll('"', "");
    const style = `width:${width}px;height:${height}px;object-fit:cover;display:block`;
    const target = at ? frameAtPoint(getEditor().page.frames, at) : null;
    if (target)
      await insertIntoFrame(
        target.frame.id,
        `<img src="synara-asset:${image.input.assetId}" alt="${alt}" style="position:absolute;left:${Math.round(target.x)}px;top:${Math.round(target.y)}px;${style}">`,
        { select: true },
      );
    else
      await createFrame(
        { ...(at ?? center), width, height },
        `<img src="synara-asset:${image.input.assetId}" alt="${alt}" style="${style}">`,
      );
  };

  return {
    moveLayers,
    orderFrames,
    editor: getEditor,
    remove,
    duplicate,
    copy,
    cut: async () => {
      const editor = getEditor();
      const copied = await copy(editor);
      const current = getEditor();
      if (copied.length && current.work.id === editor.work.id && current.page.id === editor.page.id)
        await remove(copied);
    },
    arrange,
    nudge,
    wrap,
    frameSelection: () => wrap(""),
    ungroup,
    addFlex,
    removeFlex,
    toggleClip,
    clips,
    setOpacity,
    alignText,
    formatText,
    stepText,
    stepFrame,
    unlockAll,
    selectOthers,
    copyStyles,
    pasteStyles,
    canPasteStyles: () => copiedStyle !== null,
    hasTextTargets: () => textTargets().length > 0,
    setFlag,
    toggleHidden: () => toggleFlag(LAYER_HIDDEN_ATTRIBUTE),
    toggleLocked: () => toggleFlag(LAYER_LOCKED_ATTRIBUTE),
    isFlagged: (name: string) => {
      const layers = getEditor().selection.filter(isLayerItem);
      return layers.length > 0 && layers.every((item) => elementFlag(item, name));
    },
    rename: (item: LayerItem, name: string) =>
      getEditor().run({
        kind: "edit",
        frameId: item.frameId,
        operations: [
          {
            type: "set_attributes",
            nodeId: item.layerId,
            attributes: { [LAYER_NAME_ATTRIBUTE]: name.trim() ? name.trim().slice(0, 120) : null },
          },
        ],
      }),
    selectParent,
    selectChildren,
    selectSiblings,
    cycleSibling,
    insertIntoFrame,
    createFrame,
    placeImage,
    importImageAsset,
    copyAssets: async (input: CanvasCopyAssetsInput, pageId: string) => {
      try {
        const copied = await options.copyAssets(input);
        const { work, page } = getEditor();
        return work.id === input.workId && page.id === pageId ? copied : null;
      } catch (cause) {
        options.fail(cause);
        return null;
      }
    },
    isCover: (frameId: string) => {
      const { work, page } = getEditor();
      return work.cover?.pageId === page.id && work.cover.frameId === frameId;
    },
    setCover: async (frameId: string | null) => {
      const editor = getEditor();
      if (editor.readOnly || !options.saveCover) return;
      try {
        await options.saveCover(frameId === null ? null : { pageId: editor.page.id, frameId });
      } catch (cause) {
        options.fail(cause);
      }
    },
    writable,
  };
}

export type CanvasCommands = ReturnType<typeof makeCanvasCommands>;
