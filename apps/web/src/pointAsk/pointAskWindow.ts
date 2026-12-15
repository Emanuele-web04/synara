// FILE: pointAskWindow.ts
// Purpose: The Point and ask panel's window: a blank child window this renderer opens (the desktop
//          app places and shows it by the pointer) and draws into through a React portal. Its
//          document carries the app's stylesheets and the root element's theme attributes, kept in
//          step as they change (lazy CSS chunks, theme or font size switches, dev reloads).
// Layer: Web DOM utility (desktop only)
// Exports: openPointAskWindow, PointAskWindow

export interface PointAskWindow {
  readonly window: Window;
  /** The portal target. */
  readonly root: HTMLElement;
  close(): void;
}

/** The page under the card stays see-through: the desktop window is transparent around it. */
const PANEL_DOCUMENT_CSS =
  "html,body{background:transparent!important;margin:0;padding:0;overflow:hidden}";

function isStylesheetNode(node: Node): node is HTMLStyleElement | HTMLLinkElement {
  return (
    node instanceof HTMLStyleElement ||
    (node instanceof HTMLLinkElement && node.rel.split(/\s+/).includes("stylesheet"))
  );
}

function copyStylesheetNode(
  node: HTMLStyleElement | HTMLLinkElement,
  target: Document,
): HTMLStyleElement | HTMLLinkElement {
  if (node instanceof HTMLLinkElement) {
    const link = target.createElement("link");
    link.rel = "stylesheet";
    // Absolute: the blank document resolves nothing against the app's base.
    link.href = node.href;
    if (node.media) link.media = node.media;
    return link;
  }
  const style = target.createElement("style");
  style.textContent = node.textContent;
  if (node.media) style.media = node.media;
  return style;
}

function mirrorAttributes(source: Element, target: Element): void {
  for (const attribute of Array.from(target.attributes)) {
    if (!source.hasAttribute(attribute.name)) target.removeAttribute(attribute.name);
  }
  for (const attribute of Array.from(source.attributes)) {
    if (target.getAttribute(attribute.name) !== attribute.value) {
      target.setAttribute(attribute.name, attribute.value);
    }
  }
}

/** Keeps `target`'s stylesheets and root attributes in step with `source`; returns the stop. */
function mirrorDocument(source: Document, target: Document): () => void {
  const copies = new Map<Node, HTMLStyleElement | HTMLLinkElement>();
  const anchor = target.createElement("style");
  anchor.textContent = PANEL_DOCUMENT_CSS;
  target.head.append(anchor);

  const sync = () => {
    const current = Array.from(source.head.childNodes).filter(isStylesheetNode);
    const live = new Set<Node>(current);
    for (const [original, copy] of copies) {
      if (!live.has(original)) {
        copy.remove();
        copies.delete(original);
      }
    }
    for (const node of current) {
      const copy = copies.get(node);
      if (copy && node instanceof HTMLStyleElement && copy.textContent !== node.textContent) {
        copy.textContent = node.textContent;
      }
      if (!copy) {
        const next = copyStylesheetNode(node, target);
        copies.set(node, next);
        // The panel's own rule stays last, after every app sheet.
        target.head.insertBefore(next, anchor);
      }
    }
    mirrorAttributes(source.documentElement, target.documentElement);
    mirrorAttributes(source.body, target.body);
  };

  sync();
  const observer = new MutationObserver(sync);
  observer.observe(source.head, { childList: true, subtree: true, characterData: true });
  observer.observe(source.documentElement, { attributes: true });
  observer.observe(source.body, { attributes: true });
  return () => observer.disconnect();
}

/** Opens the panel's window under `name` (the desktop app accepts only the current ask's name). */
export function openPointAskWindow(name: string, title: string): PointAskWindow | null {
  const child = window.open("about:blank", name, "popup");
  if (!child) return null;
  const document_ = child.document;
  document_.title = title;
  const stopMirroring = mirrorDocument(document, document_);
  const root = document_.createElement("div");
  document_.body.append(root);
  let closed = false;
  return {
    window: child,
    root,
    close() {
      if (closed) return;
      closed = true;
      stopMirroring();
      if (!child.closed) child.close();
    },
  };
}
