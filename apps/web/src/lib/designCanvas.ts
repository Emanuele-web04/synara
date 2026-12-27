import {
  DESIGN_CANVAS_MAX_DEPTH,
  DESIGN_CANVAS_MAX_ZOOM,
  DESIGN_CANVAS_MIN_ZOOM,
  type CanvasAsset,
  type DesignFrame,
  type DesignLayer,
  type DesignLayerTree,
  type DesignViewport,
} from "@synara/contracts";
import {
  DESIGN_HTML_TAGS,
  DESIGN_LAYER_ATTRIBUTE,
  DESIGN_VOID_TAGS,
  isDesignAttributeAllowed,
  designFontFamily,
} from "@synara/shared/designCanvasLayers";
import { designTextBlockKind } from "@synara/shared/designCanvasText";
import {
  DESIGN_SVG_ID_PREFIX,
  DESIGN_SVG_NAMESPACE,
  DESIGN_SVG_TAGS,
  DESIGN_SVG_TEXT_TAGS,
  designSvgScopedId,
  scopeDesignSvgAttribute,
} from "@synara/shared/designCanvasSvg";

type Rect = { x: number; y: number; width: number; height: number };

export const clampZoom = (zoom: number) =>
  Math.min(DESIGN_CANVAS_MAX_ZOOM, Math.max(DESIGN_CANVAS_MIN_ZOOM, zoom));

export function zoomDesignCanvas(
  view: DesignViewport,
  x: number,
  y: number,
  factor: number,
): DesignViewport {
  const zoom = clampZoom(view.zoom * factor);
  return {
    x: x - ((x - view.x) * zoom) / view.zoom,
    y: y - ((y - view.y) * zoom) / view.zoom,
    zoom,
  };
}

export function fitDesignCanvas(
  rects: readonly Rect[],
  width: number,
  height: number,
  { padding = 80, maxZoom = 1 } = {},
): DesignViewport {
  if (rects.length === 0) return { x: width / 2, y: height / 2, zoom: 1 };
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  const zoom = clampZoom(
    Math.min(
      maxZoom,
      (width - padding * 2) / Math.max(1, right - left),
      (height - padding * 2) / Math.max(1, bottom - top),
    ),
  );
  return {
    x: (width - (right - left) * zoom) / 2 - left * zoom,
    y: (height - (bottom - top) * zoom) / 2 - top * zoom,
    zoom,
  };
}

export const screenToWorld = (view: DesignViewport, x: number, y: number) => ({
  x: (x - view.x) / view.zoom,
  y: (y - view.y) / view.zoom,
});

export type DesignRenderContext = {
  assetUrl: (id: string) => string | null;
  fonts: ReadonlyMap<string, string>;
};

// Frames render in Synara's own document, so network, host vars, viewport units and pointer capture are rewritten or dropped.
const BLOCKED_PROPERTIES = new Set([
  "pointer-events",
  "cursor",
  "user-select",
  "-webkit-user-select",
  "touch-action",
  "container",
  "container-type",
  "container-name",
  "behavior",
  "-moz-binding",
  "view-transition-name",
  "anchor-name",
  "position-anchor",
  // An Electron window-drag region would take pointer input from the editor.
  "app-region",
  "-webkit-app-region",
]);
const BLOCKED_FUNCTION = /(?:image-set|attr|element|paint|cross-fade|expression|src)\s*\(/i;
const URL_PATTERN = /url\(\s*(["']?)(.*?)\1\s*\)/gi;
const DATA_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-zA-Z0-9+/=]+$/;
const ASSET_URL = /^synara-asset:([a-zA-Z0-9][a-zA-Z0-9_-]{0,79})$/;
const CUSTOM_PREFIX = "--sc-";

let probe: HTMLElement | null = null;

function rewriteValue(value: string, context: DesignRenderContext): string | null {
  if (BLOCKED_FUNCTION.test(value)) return null;
  let blocked = false;
  const withUrls = value.replace(URL_PATTERN, (_, _quote: string, raw: string) => {
    const target = raw.trim();
    const asset = ASSET_URL.exec(target);
    if (asset) {
      const url = context.assetUrl(asset[1]!);
      if (url) return `url("${url}")`;
    } else if (DATA_IMAGE.test(target)) return `url("${target}")`;
    blocked = true;
    return "none";
  });
  if (blocked) return null;
  return withUrls
    .replace(/(-?\d*\.?\d+)(?:d|s|l)?vh\b/g, "$1cqh")
    .replace(/(-?\d*\.?\d+)(?:d|s|l)?vw\b/g, "$1cqw")
    .replace(/(-?\d*\.?\d+)vmin\b/g, "$1cqmin")
    .replace(/(-?\d*\.?\d+)vmax\b/g, "$1cqmax")
    .replace(/var\(\s*--/g, `var(${CUSTOM_PREFIX}`);
}

export function rewriteDesignFontFamily(
  value: string,
  resolve: (name: string) => string | undefined,
): string {
  return value
    .split(",")
    .map((item) => {
      const name = item.trim().replace(/^["']|["']$/g, "");
      const registered = resolve(name.toLowerCase());
      return registered ? `"${registered}"` : item.trim();
    })
    .join(", ");
}

export function sanitizeDesignStyle(
  style: string,
  context: DesignRenderContext,
): Array<[property: string, value: string, priority: string]> {
  if (!style.trim()) return [];
  probe ??= document.createElement("div");
  probe.style.cssText = style;
  const result: Array<[string, string, string]> = [];
  for (let index = 0; index < probe.style.length; index++) {
    const property = probe.style.item(index);
    if (BLOCKED_PROPERTIES.has(property)) continue;
    const raw = probe.style.getPropertyValue(property);
    const value = rewriteValue(raw, context);
    if (value === null) continue;
    result.push([
      property.startsWith("--") ? `${CUSTOM_PREFIX}${property.slice(2)}` : property,
      property === "font-family" && context.fonts.size > 0
        ? rewriteDesignFontFamily(value, (name) => context.fonts.get(name))
        : value,
      probe.style.getPropertyPriority(property),
    ]);
  }
  probe.style.cssText = "";
  return result;
}

export type DesignLayerElement = HTMLElement | SVGElement;

function applyStyle(element: DesignLayerElement, style: string, context: DesignRenderContext) {
  for (const [property, value, priority] of sanitizeDesignStyle(style, context))
    element.style.setProperty(property, value, priority);
}

type ElementLayer = Extract<DesignLayer, { type: "element" }>;

/** Options are not kept disabled: a disabled select already takes no input, and one with all options disabled would show no value. */
const DESIGN_CONTROL_TAGS = new Set(["input", "textarea", "select", "button"]);
export const DESIGN_INERT_CONTROL_ATTRIBUTE = "data-synara-inert";
/** Disabled native-painted controls keep the greyed look whatever the stylesheet says, so they stay enabled and are made inert by the frame. */
const NATIVE_PAINTED_INPUT_TYPES = new Set(["checkbox", "radio", "range", "color"]);
const isNativePaintedControl = (node: ElementLayer) =>
  node.tag === "select" ||
  (node.tag === "input" &&
    NATIVE_PAINTED_INPUT_TYPES.has((node.attributes.type ?? "").trim().toLowerCase()));

const GUARDED_CONTROL_SELECTOR = `:is(input,select)[${DESIGN_INERT_CONTROL_ATTRIBUTE}]:not(:disabled)`;

/** Capture listeners on the frame root run before the control's default action; the event is not stopped so canvas gestures see it. */
function guardInertControls(root: HTMLElement) {
  const guarded = (event: Event) =>
    event.target instanceof Element && event.target.closest(GUARDED_CONTROL_SELECTOR) !== null;
  const prevent = (event: Event) => {
    if (guarded(event)) event.preventDefault();
  };
  for (const type of ["pointerdown", "mousedown", "click", "keydown", "beforeinput"])
    root.addEventListener(type, prevent, true);
  root.addEventListener(
    "focusin",
    (event) => {
      if (guarded(event)) (event.target as HTMLElement).blur();
    },
    true,
  );
}

/** Only the SVG carries a layer ID so the editor hits and selects it as one layer; its IDs and url(#id) refs are scoped to that SVG. */
function writeElementLayer(
  element: DesignLayerElement,
  node: ElementLayer,
  context: DesignRenderContext,
  layerIds: boolean,
  svg: string | null,
  range = false,
) {
  const attributes = new Map<string, string>();
  let style = "";
  const scoped = (id: string) => designSvgScopedId(svg!, id);
  for (const [name, value] of Object.entries(node.attributes)) {
    if (!isDesignAttributeAllowed(node.tag, name, value)) continue;
    if (name === "style") style = value;
    else if (svg !== null) attributes.set(name, scopeDesignSvgAttribute(scoped, name, value));
    // Scoped SVG IDs are the SVG's own; an HTML layer can never take (and shadow) one.
    else if (name === "id" && value.startsWith(DESIGN_SVG_ID_PREFIX)) continue;
    else if (name === "src") {
      const asset = ASSET_URL.exec(value);
      const url = asset ? context.assetUrl(asset[1]!) : DATA_IMAGE.test(value) ? value : null;
      if (url) attributes.set("src", url);
    } else attributes.set(name, value);
  }
  if (layerIds && !range && (svg === null || svg === node.id))
    attributes.set(DESIGN_LAYER_ATTRIBUTE, node.id);
  // Static frames: controls never take focus and links never navigate; design-enabled controls are marked so they draw enabled.
  if (DESIGN_CONTROL_TAGS.has(node.tag)) {
    const designDisabled = attributes.has("disabled");
    if (!designDisabled) attributes.set(DESIGN_INERT_CONTROL_ATTRIBUTE, "");
    else attributes.delete(DESIGN_INERT_CONTROL_ATTRIBUTE);
    if (designDisabled || !isNativePaintedControl(node)) attributes.set("disabled", "");
    else {
      attributes.set("tabindex", "-1");
      if (node.tag === "select") attributes.set("aria-disabled", "true");
    }
  }
  if (["summary", "a", "label", "details"].includes(node.tag)) attributes.set("tabindex", "-1");
  if (node.tag === "img") {
    attributes.set("draggable", "false");
    attributes.set("decoding", "async");
  }
  for (const name of element.getAttributeNames())
    if (name !== "style" && !attributes.has(name)) element.removeAttribute(name);
  // Re-setting an unchanged src would make the browser fetch the image again.
  for (const [name, value] of attributes)
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
  element.removeAttribute("style");
  applyStyle(element, style, context);
  if (node.attributes["data-hidden"] === "true")
    element.style.setProperty("display", "none", "important");
}

const sameAttributes = (a: ElementLayer["attributes"], b: ElementLayer["attributes"]) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

function reconcileChildren(parent: Node, desired: readonly Node[]): boolean {
  let changed = false;
  let cursor = parent.firstChild;
  for (const node of desired) {
    if (cursor === node) {
      cursor = cursor.nextSibling;
      continue;
    }
    if (cursor) cursor.before(node);
    else parent.appendChild(node);
    changed = true;
  }
  while (cursor) {
    const next = cursor.nextSibling;
    cursor.remove();
    cursor = next;
    changed = true;
  }
  return changed;
}

export type DesignFrameRenderer = {
  readonly root: HTMLElement;
  update: (
    frame: { layers: DesignLayerTree; style?: string | undefined },
    context: DesignRenderContext,
    options?: { skipLayerId?: string | null },
  ) => boolean;
  element: (layerId: string) => DesignLayerElement | null;
  restore: (layerId: string | null) => void;
};

export function createDesignFrameRenderer(
  owner: Document,
  {
    layerIds = true,
    root = owner.createElement("div"),
  }: { layerIds?: boolean; root?: HTMLElement } = {},
): DesignFrameRenderer {
  guardInertControls(root);
  type Entry = {
    node: DesignLayer;
    dom: DesignLayerElement | Text;
    svg: string | null;
    range: boolean;
  };
  let entries = new Map<string, Entry>();
  let lastStyle: string | undefined | null = null;
  let lastContext: DesignRenderContext | null = null;
  let lastSkip: string | null = null;
  const update: DesignFrameRenderer["update"] = (frame, context, { skipLayerId = null } = {}) => {
    let changed = false;
    const contextChanged = context !== lastContext;
    const released = lastSkip !== null && lastSkip !== skipLayerId ? lastSkip : null;
    if (contextChanged || frame.style !== lastStyle) {
      root.removeAttribute("style");
      applyStyle(root, frame.style ?? "", context);
      changed = true;
    }
    const nodes = new Map(frame.layers.nodes.map((node) => [node.id, node]));
    const next = new Map<string, Entry>();
    const keep = (id: string) => {
      const entry = entries.get(id);
      if (!entry || next.has(id)) return;
      next.set(id, entry);
      if (entry.node.type === "element") entry.node.children.forEach(keep);
    };
    const render = (
      id: string,
      depth: number,
      force: boolean,
      svg: string | null,
      parentTag: string | null,
      range = false,
    ): DesignLayerElement | Text | null => {
      const node = nodes.get(id);
      if (!node || depth > DESIGN_CANVAS_MAX_DEPTH || next.has(id)) return null;
      const previous = entries.get(id);
      if (node.type === "text") {
        if (svg !== null && !DESIGN_SVG_TEXT_TAGS.has(parentTag ?? "")) return null;
        let text = previous?.dom.nodeType === Node.TEXT_NODE ? (previous.dom as Text) : null;
        if (!text) {
          text = owner.createTextNode(node.text);
          changed = true;
        } else if (text.data !== node.text) {
          text.data = node.text;
          changed = true;
        }
        next.set(id, { node, dom: text, svg, range: false });
        return text;
      }
      const scope = svg ?? (node.tag === "svg" ? node.id : null);
      if (scope === null ? !DESIGN_HTML_TAGS.has(node.tag) : !DESIGN_SVG_TAGS.has(node.tag))
        return null;
      if (scope !== null && DESIGN_SVG_TEXT_TAGS.has(parentTag ?? "")) return null;
      const namespace = scope === null ? "http://www.w3.org/1999/xhtml" : DESIGN_SVG_NAMESPACE;
      const reused =
        previous?.dom.nodeType === Node.ELEMENT_NODE &&
        (previous.dom as Element).localName === node.tag &&
        (previous.dom as Element).namespaceURI === namespace
          ? (previous.dom as DesignLayerElement)
          : null;
      const element =
        reused ??
        (scope === null
          ? owner.createElement(node.tag)
          : (owner.createElementNS(DESIGN_SVG_NAMESPACE, node.tag) as SVGElement));
      if (id === skipLayerId && reused) {
        next.set(id, { node: previous!.node, dom: element, svg: scope, range });
        if (previous!.node.type === "element") previous!.node.children.forEach(keep);
        return element;
      }
      const refresh =
        force ||
        id === released ||
        (reused !== null && (previous!.svg !== scope || previous!.range !== range));
      if (
        !reused ||
        contextChanged ||
        refresh ||
        (previous!.node !== node &&
          (previous!.node.type !== "element" ||
            !sameAttributes(previous!.node.attributes, node.attributes)))
      ) {
        writeElementLayer(element, node, context, layerIds, scope, range);
        changed = true;
      }
      next.set(id, { node, dom: element, svg: scope, range });
      if (!DESIGN_VOID_TAGS.has(node.tag)) {
        const rich =
          scope === null &&
          node.children.some((child) => nodes.get(child)?.type === "element") &&
          designTextBlockKind(nodes, id) === "rich";
        const children: Node[] = [];
        for (const child of node.children) {
          const dom = render(child, depth + 1, refresh, scope, node.tag, rich);
          if (dom) children.push(dom);
        }
        if (reconcileChildren(element, children)) changed = true;
      } else if (element.firstChild) {
        element.replaceChildren();
        changed = true;
      }
      return element;
    };
    const roots: Node[] = [];
    for (const id of frame.layers.roots) {
      const dom = render(id, 0, false, null, null);
      if (dom) roots.push(dom);
    }
    if (reconcileChildren(root, roots)) changed = true;
    entries = next;
    lastStyle = frame.style;
    lastContext = context;
    lastSkip = skipLayerId;
    return changed;
  };
  const restore: DesignFrameRenderer["restore"] = (layerId) => {
    if (!lastContext) return;
    if (layerId === null) {
      root.removeAttribute("style");
      applyStyle(root, lastStyle ?? "", lastContext);
      return;
    }
    const entry = entries.get(layerId);
    if (layerId === lastSkip || entry?.node.type !== "element") return;
    if (entry.dom.nodeType === Node.ELEMENT_NODE)
      writeElementLayer(
        entry.dom as DesignLayerElement,
        entry.node,
        lastContext,
        layerIds,
        entry.svg,
        entry.range,
      );
  };
  return {
    root,
    update,
    element: (layerId) => {
      const dom = entries.get(layerId)?.dom;
      return dom && dom.nodeType === Node.ELEMENT_NODE ? (dom as DesignLayerElement) : null;
    },
    restore,
  };
}

export const DESIGN_FRAME_BASE_CSS = [
  ":host{all:initial;display:block;position:relative;overflow:clip;contain:strict;container-type:size;}",
  ":host>div{position:relative;width:100%;height:100%;overflow:hidden;box-sizing:border-box;background:#fff;color:#000;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;font-size:16px;line-height:normal;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;}",
  "*,*::before,*::after{box-sizing:border-box;}",
  // Controls take the frame's font, not the small browser one; zero specificity so inline styles always win.
  ":where(button,input,select,textarea,optgroup,option){font:inherit;font-feature-settings:inherit;font-variation-settings:inherit;letter-spacing:inherit;}",
  `:where([${DESIGN_INERT_CONTROL_ATTRIBUTE}]):disabled{opacity:1;cursor:default;}`,
  `:where(button,input:is([type=button],[type=submit],[type=reset]))[${DESIGN_INERT_CONTROL_ATTRIBUTE}]:disabled{color:buttontext;background-color:buttonface;border-color:buttonborder;}`,
  `:where(input:not([type=button],[type=submit],[type=reset]),textarea)[${DESIGN_INERT_CONTROL_ATTRIBUTE}]:disabled{color:fieldtext;background-color:field;border-color:light-dark(#767676,#858585);}`,
  ":host>div *{-webkit-user-select:none;user-select:none;}",
  "[data-synara-editing],[data-synara-editing] *{-webkit-user-select:text!important;user-select:text!important;cursor:text;}",
  "[data-synara-editing]{outline:none;caret-color:currentColor;}",
  "::highlight(synara-canvas-text){background-color:Highlight;}",
].join("");

export function buildDesignFrameRoot(
  owner: Document,
  frame: { layers: DesignLayerTree; style?: string | undefined },
  context: DesignRenderContext,
  options: { layerIds?: boolean; root?: HTMLElement } = {},
): HTMLElement {
  const renderer = createDesignFrameRenderer(owner, options);
  renderer.update(frame, context);
  return renderer.root;
}

export function attachDesignFrameRenderer(shadow: ShadowRoot): DesignFrameRenderer {
  const sheet = shadow.ownerDocument.createElement("style");
  sheet.textContent = DESIGN_FRAME_BASE_CSS;
  const renderer = createDesignFrameRenderer(shadow.ownerDocument);
  shadow.replaceChildren(sheet, renderer.root);
  return renderer;
}

export function renderDesignFrame(
  shadow: ShadowRoot,
  frame: { layers: DesignLayerTree; style?: string | undefined },
  context: DesignRenderContext,
): HTMLElement {
  const renderer = attachDesignFrameRenderer(shadow);
  renderer.update(frame, context);
  return renderer.root;
}

export function base64ToBytes(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

export type LoadedCanvasAsset = CanvasAsset & { data: string };

const assetUrls = new Map<
  string,
  { url: string; uses: number; revoke?: ReturnType<typeof setTimeout> | undefined }
>();
const ASSET_URL_GRACE_MS = 5_000;

export function acquireAssetUrl(asset: LoadedCanvasAsset): string {
  const existing = assetUrls.get(asset.sha256);
  if (existing) {
    clearTimeout(existing.revoke);
    existing.revoke = undefined;
    existing.uses++;
    return existing.url;
  }
  const url = URL.createObjectURL(new Blob([base64ToBytes(asset.data)], { type: asset.mimeType }));
  assetUrls.set(asset.sha256, { url, uses: 1 });
  return url;
}

export function releaseAssetUrl(asset: CanvasAsset): void {
  const existing = assetUrls.get(asset.sha256);
  if (!existing || --existing.uses > 0) return;
  existing.revoke = setTimeout(() => {
    if (assetUrls.get(asset.sha256) !== existing || existing.uses > 0) return;
    URL.revokeObjectURL(existing.url);
    assetUrls.delete(asset.sha256);
  }, ASSET_URL_GRACE_MS);
}

export { designFontFamily };
const registeredFontSets = new Map<string, string>();
const authoredFontNames = new Map<string, string>();
const registeredFaces = new Map<
  string,
  { face: FontFace; uses: number; remove?: ReturnType<typeof setTimeout> | undefined }
>();
const FONT_FACE_GRACE_MS = 60_000;

const faceKey = (asset: CanvasAsset) =>
  JSON.stringify([
    asset.sha256,
    asset.font?.weight ?? "100 900",
    asset.font?.style ?? "normal",
    asset.font?.unicodeRange ?? "",
  ]);

export function designFontMap(assets: readonly CanvasAsset[]): Map<string, string> {
  const groups = new Map<string, { name: string; faces: Set<string> }>();
  for (const asset of assets) {
    if (asset.mimeType !== "font/woff2") continue;
    const name = designFontFamily(asset);
    const key = name.toLowerCase();
    const group = groups.get(key) ?? { name, faces: new Set<string>() };
    group.faces.add(faceKey(asset));
    groups.set(key, group);
  }
  const fonts = new Map<string, string>();
  for (const [key, group] of groups) {
    const signature = JSON.stringify([key, [...group.faces].toSorted()]);
    let registered = registeredFontSets.get(signature);
    if (!registered) {
      registered = `SynaraCanvas ${registeredFontSets.size + 1}`;
      registeredFontSets.set(signature, registered);
      authoredFontNames.set(registered.toLowerCase(), group.name);
    }
    fonts.set(key, registered);
  }
  return fonts;
}

export const authoredDesignFontName = (registered: string) =>
  authoredFontNames.get(registered.toLowerCase());

/** Takes a reference on a face that is already registered; false means its data must be loaded first. */
export function retainDesignFont(asset: CanvasAsset, registeredFamily: string): boolean {
  const existing = registeredFaces.get(`${registeredFamily}:${faceKey(asset)}`);
  if (!existing) return false;
  clearTimeout(existing.remove);
  existing.remove = undefined;
  existing.uses++;
  return true;
}

export function acquireDesignFont(asset: LoadedCanvasAsset, registeredFamily: string): boolean {
  if (asset.mimeType !== "font/woff2") return false;
  if (retainDesignFont(asset, registeredFamily)) return true;
  if (typeof FontFace === "undefined") return false;
  try {
    const face = new FontFace(registeredFamily, base64ToBytes(asset.data), {
      weight: asset.font?.weight ?? "100 900",
      style: asset.font?.style ?? "normal",
      ...(asset.font?.unicodeRange ? { unicodeRange: asset.font.unicodeRange } : {}),
      display: "swap",
    });
    document.fonts.add(face);
    registeredFaces.set(`${registeredFamily}:${faceKey(asset)}`, { face, uses: 1 });
    void face.load().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export function releaseDesignFont(asset: CanvasAsset, registeredFamily: string): void {
  const key = `${registeredFamily}:${faceKey(asset)}`;
  const existing = registeredFaces.get(key);
  if (!existing || --existing.uses > 0) return;
  existing.remove = setTimeout(() => {
    document.fonts.delete(existing.face);
    registeredFaces.delete(key);
  }, FONT_FACE_GRACE_MS);
}

/** Inline data URLs for isolated SVG rasterization, where blob URLs and FontFace do not reach. */
export function exportRenderContext(assets: readonly LoadedCanvasAsset[]): {
  context: DesignRenderContext;
  fontCss: string;
} {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const fonts = designFontMap(assets);
  let fontCss = "";
  for (const asset of assets) {
    if (asset.mimeType !== "font/woff2") continue;
    const family = fonts.get(designFontFamily(asset).toLowerCase())!;
    fontCss += `@font-face{font-family:"${family}";src:url("data:font/woff2;base64,${asset.data}") format("woff2");font-weight:${asset.font?.weight ?? "100 900"};font-style:${asset.font?.style ?? "normal"};${asset.font?.unicodeRange ? `unicode-range:${asset.font.unicodeRange};` : ""}}`;
  }
  return {
    context: {
      fonts,
      assetUrl: (id) => {
        const asset = byId.get(id);
        return asset && asset.mimeType !== "font/woff2"
          ? `data:${asset.mimeType};base64,${asset.data}`
          : null;
      },
    },
    fontCss,
  };
}

export function buildDesignFrameExport(
  frame: Pick<DesignFrame, "layers" | "style" | "width" | "height">,
  assets: readonly LoadedCanvasAsset[],
  isolateLayerId?: string,
): HTMLElement {
  const { context, fontCss } = exportRenderContext(assets);
  const host = document.createElementNS("http://www.w3.org/1999/xhtml", "div") as HTMLElement;
  host.setAttribute(
    "style",
    `all:initial;display:block;position:relative;overflow:hidden;contain:strict;container-type:size;width:${frame.width}px;height:${frame.height}px;`,
  );
  const sheet = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
  // The SVG image is its own document, so the host selector becomes this wrapper's children.
  sheet.textContent = `${fontCss}${DESIGN_FRAME_BASE_CSS.replaceAll(":host>div", "[data-synara-export-root]").replace(/:host\{[^}]*\}/, "")}`;
  const root = buildDesignFrameRoot(document, frame, context, {
    layerIds: isolateLayerId !== undefined,
  });
  root.setAttribute("data-synara-export-root", "");
  if (isolateLayerId !== undefined) {
    // visibility inherits but a visible descendant still paints in a hidden ancestor, so the layer keeps its layout and styles.
    const target = [...root.querySelectorAll<HTMLElement>(`[${DESIGN_LAYER_ATTRIBUTE}]`)].find(
      (element) => element.getAttribute(DESIGN_LAYER_ATTRIBUTE) === isolateLayerId,
    );
    root.style.setProperty("visibility", "hidden", "important");
    target?.style.setProperty("visibility", "visible", "important");
    for (const element of root.querySelectorAll(`[${DESIGN_LAYER_ATTRIBUTE}]`))
      element.removeAttribute(DESIGN_LAYER_ATTRIBUTE);
  }
  host.append(sheet, root);
  return host;
}
