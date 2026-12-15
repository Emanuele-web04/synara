// FILE: renderStaticMarkup.ts
// Purpose: Minimal synchronous React-element-to-HTML/SVG string serializer for
//          pure icon components, removing the 414 KB `react-dom/server` bundle
//          from the production web client.
// Layer: Web UI utility
// Exports: renderStaticMarkup

import * as React from "react";
import { isValidElement, type ReactElement, type ReactNode } from "react";

const REACT_FRAGMENT_TYPE = Symbol.for("react.fragment");
const REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref");
const REACT_MEMO_TYPE = Symbol.for("react.memo");
const REACT_CONSUMER_TYPE = Symbol.for("react.consumer");
const REACT_CONTEXT_TYPE = Symbol.for("react.context");
const REACT_MEMO_CACHE_SENTINEL = Symbol.for("react.memo_cache_sentinel");

interface StaticContext {
  _currentValue?: unknown;
}

const isContext = (value: unknown): value is StaticContext =>
  typeof value === "object" &&
  value !== null &&
  (value as { $$typeof?: unknown }).$$typeof === REACT_CONTEXT_TYPE;

const noop = () => {};
let staticIdCounter = 0;

// Production builds run every component through React Compiler, whose output calls the
// `useMemoCache` hook, and some icons call `useId`. React resolves hooks through the
// shared dispatcher, which is only set while React itself renders, so a component called
// directly here would throw "Invalid hook call". This dispatcher answers every hook the
// way a one-shot static render does (`react-dom/server` behaves the same): state keeps its
// initial value, effects never run, and context reads the current or default value.
const STATIC_HOOK_DISPATCHER = {
  readContext: (context: StaticContext) => context._currentValue,
  use: (usable: unknown) => {
    if (isContext(usable)) return usable._currentValue;
    throw new Error("renderStaticMarkup cannot render a component that suspends.");
  },
  useContext: (context: StaticContext) => context._currentValue,
  useCallback: <T>(callback: T) => callback,
  useMemo: <T>(create: () => T) => create(),
  useRef: <T>(initialValue: T) => ({ current: initialValue }),
  useState: <T>(initialState: T | (() => T)) => [
    typeof initialState === "function" ? (initialState as () => T)() : initialState,
    noop,
  ],
  useReducer: <S, I>(_reducer: unknown, initialArg: I, init?: (arg: I) => S) => [
    init ? init(initialArg) : initialArg,
    noop,
  ],
  useEffect: noop,
  useLayoutEffect: noop,
  useInsertionEffect: noop,
  useImperativeHandle: noop,
  useDebugValue: noop,
  useDeferredValue: <T>(value: T) => value,
  useTransition: () => [false, noop],
  useSyncExternalStore: <T>(
    _subscribe: unknown,
    getSnapshot: () => T,
    getServerSnapshot?: () => T,
  ) => (getServerSnapshot ?? getSnapshot)(),
  useId: () => {
    staticIdCounter += 1;
    return `_s${staticIdCounter.toString(32)}_`;
  },
  useHostTransitionStatus: () => null,
  useFormState: <S>(_action: unknown, initialState: S) => [initialState, noop, false],
  useActionState: <S>(_action: unknown, initialState: S) => [initialState, noop, false],
  useOptimistic: <S>(passthrough: S) => [passthrough, noop],
  useMemoCache: (size: number) =>
    Array.from<unknown>({ length: size }).fill(REACT_MEMO_CACHE_SENTINEL),
  useCacheRefresh: () => noop,
  useEffectEvent: <T>(callback: T) => callback,
};

// React keeps the active hook dispatcher on this internal object; `react-dom` and the
// compiler runtime read it from the same place.
const reactSharedInternals = (
  React as unknown as {
    readonly __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: { H: unknown };
  }
).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

function withStaticHookDispatcher<T>(render: () => T): T {
  if (!reactSharedInternals) return render();
  const previousDispatcher = reactSharedInternals.H;
  reactSharedInternals.H = STATIC_HOOK_DISPATCHER;
  try {
    return render();
  } finally {
    reactSharedInternals.H = previousDispatcher;
  }
}

const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const CASE_SENSITIVE_SVG_ATTRS = new Set([
  "viewBox",
  "preserveAspectRatio",
  "gradientUnits",
  "gradientTransform",
  "patternUnits",
  "patternContentUnits",
  "patternTransform",
  "clipPathUnits",
  "maskUnits",
  "maskContentUnits",
  "filterUnits",
  "primitiveUnits",
  "markerWidth",
  "markerHeight",
  "markerUnits",
  "refX",
  "refY",
  "stdDeviation",
  "baseFrequency",
  "numOctaves",
  "spreadMethod",
  "pathLength",
  "textLength",
  "lengthAdjust",
  "startOffset",
]);

const DIRECT_ATTR_MAP: Readonly<Record<string, string>> = {
  className: "class",
  htmlFor: "for",
  tabIndex: "tabindex",
  readOnly: "readonly",
  crossOrigin: "crossorigin",
  xlinkHref: "xlink:href",
  xmlnsXlink: "xmlns:xlink",
  xmlSpace: "xml:space",
  xmlLang: "xml:lang",
};

const UNITLESS_STYLE_PROPS = new Set([
  "animationIterationCount",
  "aspectRatio",
  "columnCount",
  "fillOpacity",
  "flex",
  "flexGrow",
  "flexShrink",
  "fontWeight",
  "lineHeight",
  "opacity",
  "order",
  "orphans",
  "scale",
  "stopOpacity",
  "strokeDashoffset",
  "strokeMiterlimit",
  "strokeOpacity",
  "strokeWidth",
  "widows",
  "zIndex",
  "zoom",
]);

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeAttr(value: string): string {
  return escapeText(value).replaceAll('"', "&quot;");
}

function toKebabCase(name: string): string {
  return name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
}

function normalizeStylePropName(name: string): string {
  if (name.startsWith("--")) return name;
  const hyphenated = toKebabCase(name);
  if (/^(?:webkit|moz|ms|o)-/u.test(hyphenated)) {
    return `-${hyphenated}`;
  }
  return hyphenated;
}

function serializeStyleObject(style: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, rawValue] of Object.entries(style)) {
    if (rawValue === undefined || rawValue === null || typeof rawValue === "boolean") continue;
    const value =
      typeof rawValue === "number"
        ? rawValue === 0 || UNITLESS_STYLE_PROPS.has(key) || key.startsWith("--")
          ? String(rawValue)
          : `${rawValue}px`
        : String(rawValue).trim();
    if (value.length === 0) continue;
    parts.push(`${normalizeStylePropName(key)}:${value}`);
  }
  return parts.join(";");
}

function resolveAttributeName(propName: string): string | null {
  if (
    propName === "children" ||
    propName === "key" ||
    propName === "ref" ||
    propName === "dangerouslySetInnerHTML" ||
    /^on[A-Z]/u.test(propName)
  ) {
    return null;
  }
  const direct = DIRECT_ATTR_MAP[propName];
  if (direct !== undefined) return direct;
  if (propName.startsWith("data-") || propName.startsWith("aria-")) return propName;
  if (CASE_SENSITIVE_SVG_ATTRS.has(propName)) return propName;
  if (/[A-Z]/u.test(propName)) return toKebabCase(propName);
  return propName;
}

function serializeAttributes(props: Record<string, unknown>): string {
  let out = "";
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || typeof value === "function") continue;
    if (key === "style" && typeof value === "object") {
      const cssText = serializeStyleObject(value as Record<string, unknown>);
      if (cssText.length > 0) {
        out += ` style="${escapeAttr(cssText)}"`;
      }
      continue;
    }
    const attrName = resolveAttributeName(key);
    if (attrName === null) continue;
    if (typeof value === "boolean") {
      if (attrName.startsWith("aria-") || attrName.startsWith("data-")) {
        out += ` ${attrName}="${value ? "true" : "false"}"`;
      } else if (value) {
        out += ` ${attrName}=""`;
      }
      continue;
    }
    out += ` ${attrName}="${escapeAttr(String(value))}"`;
  }
  return out;
}

function renderNode(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") {
    return "";
  }
  if (typeof node === "string") {
    return escapeText(node);
  }
  if (typeof node === "number" || typeof node === "bigint") {
    return String(node);
  }
  if (Array.isArray(node)) {
    let out = "";
    for (const item of node) {
      out += renderNode(item);
    }
    return out;
  }
  if (!isValidElement(node)) {
    return "";
  }

  const element = node as ReactElement<Record<string, unknown>>;
  const { type, props } = element;

  if (typeof type === "string") {
    const attrs = serializeAttributes(props);
    if (VOID_ELEMENTS.has(type)) {
      return `<${type}${attrs}/>`;
    }
    const dangerous = props.dangerouslySetInnerHTML as { __html?: string } | undefined;
    const innerHtml =
      dangerous && typeof dangerous.__html === "string"
        ? dangerous.__html
        : renderNode(props.children as ReactNode);
    return `<${type}${attrs}>${innerHtml}</${type}>`;
  }

  if (typeof type === "symbol") {
    if (type === REACT_FRAGMENT_TYPE) {
      return renderNode(props.children as ReactNode);
    }
    return "";
  }

  if (typeof type === "function") {
    const prototype = (type as { prototype?: { isReactComponent?: unknown } }).prototype;
    if (prototype?.isReactComponent) {
      const ComponentClass = type as unknown as new (props: Record<string, unknown>) => {
        render: () => ReactNode;
      };
      return renderNode(new ComponentClass(props).render());
    }
    const fn = type as (props: Record<string, unknown>) => ReactNode;
    return renderNode(fn(props));
  }

  if (typeof type === "object" && type !== null) {
    const exotic = type as {
      $$typeof?: symbol;
      render?: (props: Record<string, unknown>, ref: null) => ReactNode;
      type?: unknown;
      _context?: { _currentValue?: unknown };
      _currentValue?: unknown;
    };
    if (exotic.$$typeof === REACT_FORWARD_REF_TYPE && typeof exotic.render === "function") {
      return renderNode(exotic.render(props, null));
    }
    if (exotic.$$typeof === REACT_MEMO_TYPE && exotic.type !== undefined) {
      return renderNode({ ...element, type: exotic.type as ReactElement["type"] });
    }
    if (
      (exotic.$$typeof === REACT_CONSUMER_TYPE || exotic.$$typeof === REACT_CONTEXT_TYPE) &&
      typeof props.children === "function"
    ) {
      const currentValue =
        exotic.$$typeof === REACT_CONSUMER_TYPE
          ? exotic._context?._currentValue
          : exotic._currentValue;
      return renderNode((props.children as (value: unknown) => ReactNode)(currentValue));
    }
    // React 19 renders a context object as its own provider.
    if (exotic.$$typeof === REACT_CONTEXT_TYPE) {
      const previousValue = exotic._currentValue;
      exotic._currentValue = props.value;
      try {
        return renderNode(props.children as ReactNode);
      } finally {
        exotic._currentValue = previousValue;
      }
    }
  }

  return "";
}

/**
 * Serializes a React element tree into static HTML/SVG markup, the way
 * `renderToStaticMarkup` does for the components it supports: hooks answer as in a
 * one-shot render and effects never run. Intended for SVG glyphs rendered into native
 * menus or imperative Lexical chips.
 */
export function renderStaticMarkup(element: ReactNode): string {
  return withStaticHookDispatcher(() => renderNode(element));
}
