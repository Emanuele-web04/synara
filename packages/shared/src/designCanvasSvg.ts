import type { DesignLayerTree } from "@synara/contracts";

export const DESIGN_SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** SVG layers allow no script, embedded HTML, external references (`use`, `image`, `a`), animation or style sheets. */
export const DESIGN_SVG_TAGS: ReadonlySet<string> = new Set([
  "svg",
  "g",
  "defs",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask",
  "title",
  "desc",
]);

export const DESIGN_SVG_TEXT_TAGS: ReadonlySet<string> = new Set(["title", "desc"]);

const GRADIENT_TAGS = new Set(["linearGradient", "radialGradient"]);

/** The prefix holds a dot, which no layer ID can, so `sc.<layer>.<id>` is unique to one SVG layer. */
export const DESIGN_SVG_ID_PREFIX = "sc.";

const SVG_ID = /^[A-Za-z_][A-Za-z0-9_-]{0,79}$/;
const FRAGMENT_URL = /url\(\s*(["']?)#([A-Za-z_][A-Za-z0-9_-]{0,79})\1\s*\)/g;
const ANY_URL = /url\s*\(/i;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
// No rem or viewport units: they would follow Synara's own document, not the frame.
const LENGTH =
  /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?:px|em|ex|ch|pt|pc|cm|mm|in|q|%)?$/i;
const PERCENT_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?%?$/;
const PATH_DATA = /^[MmZzLlHhVvCcSsQqTtAa0-9eE.,+\-\s]*$/;
const NUMBER_LIST = /^[0-9eE.,+\-\s]*$/;
const TRANSFORM_FUNCTION = /(?:matrix|translate|scale|rotate|skewX|skewY)\s*\([0-9eE.,+\-\s]*\)/g;
const COLOR_FUNCTIONS = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
]);
const COLOR_CHARACTERS = /^[#A-Za-z0-9\s.,%()+\-/]*$/;
const MAX_VALUE = 1024;

const tokens = (value: string) =>
  value
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
const keywords =
  (...allowed: string[]) =>
  (value: string) =>
    allowed.includes(value.trim()) ? null : "has an unsupported value";
const matches = (pattern: RegExp) => (value: string) =>
  pattern.test(value.trim()) ? null : "has an unsupported value";

function colorProblem(value: string, references: boolean): string | null {
  if (value.length > MAX_VALUE) return "is too long";
  const rest = references ? value.replace(FRAGMENT_URL, " ") : value;
  if (ANY_URL.test(rest))
    return references ? "may only reference an element of its own SVG" : "loads a resource";
  if (!COLOR_CHARACTERS.test(rest)) return "has an unsupported value";
  for (const match of rest.matchAll(/([A-Za-z-]+)\s*\(/g))
    if (!COLOR_FUNCTIONS.has(match[1]!.toLowerCase())) return `uses ${match[1]}()`;
  return null;
}

const length = (value: string) => (LENGTH.test(value.trim()) ? null : "has an unsupported value");
const lengthOrAuto = (value: string) => (value.trim() === "auto" ? null : length(value));
const percentNumber = matches(PERCENT_NUMBER);
const number = matches(NUMBER);
const transform = (value: string) =>
  value.length <= MAX_VALUE && /^[\s,]*$/.test(value.replace(TRANSFORM_FUNCTION, " "))
    ? null
    : "has an unsupported value";

type Rule = (value: string, tag: string) => string | null;

const SVG_ATTRIBUTES: Readonly<Record<string, Rule>> = {
  id: (value) => (SVG_ID.test(value) ? null : "must be a plain identifier"),
  class: () => null,
  style: () => null,
  role: () => null,
  "aria-hidden": () => null,
  "aria-label": () => null,
  "aria-labelledby": () => null,
  "aria-describedby": () => null,
  viewBox: (value, tag) =>
    tag === "svg" && tokens(value).length === 4 && tokens(value).every((item) => NUMBER.test(item))
      ? null
      : "has an unsupported value",
  preserveAspectRatio: (value, tag) =>
    tag === "svg" &&
    /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max))(?:\s+(?:meet|slice))?$/.test(value.trim())
      ? null
      : "has an unsupported value",
  x: length,
  y: length,
  width: lengthOrAuto,
  height: lengthOrAuto,
  x1: length,
  y1: length,
  x2: length,
  y2: length,
  cx: length,
  cy: length,
  r: length,
  rx: lengthOrAuto,
  ry: lengthOrAuto,
  fx: length,
  fy: length,
  fr: length,
  d: (value) => (PATH_DATA.test(value) ? null : "is not path data"),
  points: (value) =>
    NUMBER_LIST.test(value) && tokens(value).every((item) => NUMBER.test(item))
      ? null
      : "has an unsupported value",
  pathLength: number,
  offset: percentNumber,
  transform,
  gradientTransform: transform,
  fill: (value) => colorProblem(value, true),
  stroke: (value) => colorProblem(value, true),
  color: (value) => colorProblem(value, false),
  "stop-color": (value) => colorProblem(value, false),
  opacity: percentNumber,
  "fill-opacity": percentNumber,
  "stroke-opacity": percentNumber,
  "stop-opacity": percentNumber,
  "fill-rule": keywords("nonzero", "evenodd", "inherit"),
  "clip-rule": keywords("nonzero", "evenodd", "inherit"),
  "stroke-width": length,
  "stroke-linecap": keywords("butt", "round", "square", "inherit"),
  "stroke-linejoin": keywords("miter", "miter-clip", "round", "bevel", "arcs", "inherit"),
  "stroke-miterlimit": number,
  "stroke-dasharray": (value) =>
    value.trim() === "none" ||
    (value.length <= MAX_VALUE &&
      tokens(value).length > 0 &&
      tokens(value).every((item) => LENGTH.test(item)))
      ? null
      : "has an unsupported value",
  "stroke-dashoffset": length,
  "paint-order": matches(/^(?:normal|(?:fill|stroke|markers)(?:\s+(?:fill|stroke|markers)){0,2})$/),
  "vector-effect": keywords("none", "non-scaling-stroke"),
  "shape-rendering": keywords("auto", "optimizeSpeed", "crispEdges", "geometricPrecision"),
  "color-interpolation": keywords("auto", "sRGB", "linearRGB"),
  "transform-origin": (value) =>
    value.length <= 64 && /^[a-z0-9.%\s+-]+$/i.test(value) ? null : "has an unsupported value",
  visibility: keywords("visible", "hidden", "collapse", "inherit"),
  display: keywords("none", "inline", "block", "inline-block", "inherit"),
  overflow: keywords("visible", "hidden", "auto", "scroll", "clip", "inherit"),
  "clip-path": (value) =>
    value.trim() === "none" ||
    /^url\(\s*(["']?)#[A-Za-z_][A-Za-z0-9_-]{0,79}\1\s*\)$/.test(value.trim())
      ? null
      : "may only reference an element of its own SVG",
  mask: (value) =>
    value.trim() === "none" ||
    /^url\(\s*(["']?)#[A-Za-z_][A-Za-z0-9_-]{0,79}\1\s*\)$/.test(value.trim())
      ? null
      : "may only reference an element of its own SVG",
  href: (value, tag) =>
    GRADIENT_TAGS.has(tag) && /^#[A-Za-z_][A-Za-z0-9_-]{0,79}$/.test(value.trim())
      ? null
      : "may only point a gradient at another gradient of its own SVG",
  gradientUnits: keywords("userSpaceOnUse", "objectBoundingBox"),
  clipPathUnits: keywords("userSpaceOnUse", "objectBoundingBox"),
  maskUnits: keywords("userSpaceOnUse", "objectBoundingBox"),
  maskContentUnits: keywords("userSpaceOnUse", "objectBoundingBox"),
  spreadMethod: keywords("pad", "reflect", "repeat"),
};

export function designSvgAttributeProblem(tag: string, name: string, value: string): string | null {
  if (/^data-[a-z0-9_.:-]+$/.test(name)) return null;
  if (/^on/i.test(name)) return "event handlers never run on the canvas";
  if (name.includes(":") || /^xml/i.test(name)) return "XML namespace attributes are not supported";
  const rule = Object.hasOwn(SVG_ATTRIBUTES, name) ? SVG_ATTRIBUTES[name] : undefined;
  if (!rule) return "is not a supported SVG attribute";
  return rule(value, tag);
}

export const designSvgScopedId = (svgLayerId: string, id: string) =>
  `${DESIGN_SVG_ID_PREFIX}${svgLayerId}.${id}`;

/** Scoping ids and references keeps one SVG from reaching or shadowing another SVG's, an HTML layer's or another frame's definitions. */
export function scopeDesignSvgAttribute(
  scoped: (id: string) => string,
  name: string,
  value: string,
): string {
  if (name === "id") return scoped(value.trim());
  if (name === "href") return `#${scoped(value.trim().slice(1))}`;
  if (name === "fill" || name === "stroke" || name === "clip-path" || name === "mask")
    return value.replace(
      FRAGMENT_URL,
      (_match, _quote: string, id: string) => `url(#${scoped(id)})`,
    );
  return value;
}

export function designSvgUsesCurrentColor(tree: DesignLayerTree, svgLayerId: string): boolean {
  const nodes = new Map(tree.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const visit = (id: string): boolean => {
    const node = nodes.get(id);
    if (node?.type !== "element" || seen.has(id)) return false;
    seen.add(id);
    return (
      Object.values(node.attributes).some((value) => /currentcolor/i.test(value)) ||
      node.children.some(visit)
    );
  };
  return visit(svgLayerId);
}
