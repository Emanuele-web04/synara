// FILE: browserExtension/cdp.ts
// Purpose: Page primitives over one attached tab: read, navigate, click, type,
//          screenshot. Every action is a CDP command through the extension's
//          debugger attachment, so it acts on the real page the user sees.
// Layer: Desktop browser extension relay

import { base64url, randomBytes } from "./crypto.ts";
import { ExtensionRpcError, type ExtensionLink } from "./link.ts";

export type CdpLink = Pick<ExtensionLink, "sendCdp">;

const DEFAULT_READ_TEXT_LIMIT = 20_000;
const DEFAULT_READ_ELEMENT_LIMIT = 200;
const NAVIGATION_TIMEOUT_MS = 30_000;

export interface PageElement {
  readonly ref: string;
  readonly tag: string;
  readonly role?: string;
  readonly name: string;
  readonly href?: string;
  readonly disabled?: boolean;
}

export interface PageRead {
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly textTruncated: boolean;
  readonly elements: readonly PageElement[];
  readonly elementsTruncated: boolean;
}

export interface CdpError extends Error {
  readonly cdpMethod: string;
}

function cdpError(method: string, error: unknown): unknown {
  if (!(error instanceof ExtensionRpcError)) return error;
  return Object.assign(new Error(`${method}: ${error.message}`), { cdpMethod: method });
}

function recoverCommandFailure<T>(error: unknown, fallback: T): T {
  if (error instanceof Error && "cdpMethod" in error) return fallback;
  throw error;
}

/** Runs an expression in the page's main frame and returns its JSON value. */
export async function evaluate<T>(
  link: CdpLink,
  tabId: number,
  expression: string,
  options: { readonly awaitPromise?: boolean; readonly contextId?: number } = {},
): Promise<T> {
  const response = await link
    .sendCdp<{
      result?: { value?: unknown; description?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(tabId, "Runtime.evaluate", {
      expression,
      ...(options.contextId === undefined ? {} : { contextId: options.contextId }),
      returnByValue: true,
      awaitPromise: options.awaitPromise !== false,
      userGesture: true,
    })
    .catch((error: unknown) => {
      throw cdpError("Runtime.evaluate", error);
    });
  if (response.exceptionDetails) {
    const detail =
      response.exceptionDetails.exception?.description ??
      response.exceptionDetails.text ??
      "Script threw";
    throw new Error(`Page script failed: ${detail.slice(0, 500)}`);
  }
  return response.result?.value as T;
}

// A named world survives repeated reads of a document. The page cannot edit its
// refs or replace the DOM methods we use to resolve them.
async function elementContext(link: CdpLink, tabId: number): Promise<number> {
  const { frameTree } = await link.sendCdp<{ frameTree: { frame: { id: string } } }>(
    tabId,
    "Page.getFrameTree",
  );
  const { executionContextId } = await link.sendCdp<{ executionContextId: number }>(
    tabId,
    "Page.createIsolatedWorld",
    { frameId: frameTree.frame.id, worldName: "synara-browser" },
  );
  if (!Number.isInteger(executionContextId)) throw new Error("Cannot inspect this document.");
  return executionContextId;
}

const ELEMENT_SCRIPT = `
  const key = Symbol.for("synara.browser.refs");
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility === "visible";
  };
  const disabled = (element) => element.matches(":disabled") || !!element.closest('[inert],[aria-disabled="true"]');
  const name = (element) => {
    const labelledBy = element.getAttribute("aria-labelledby")?.split(/\\s+/)
      .map((id) => document.getElementById(id)?.textContent).join(" ").trim();
    return (labelledBy || element.getAttribute("aria-label") ||
      element.labels?.[0]?.innerText ||
      (element.matches("input[type=button],input[type=submit],input[type=reset]") ? element.value : "") ||
      (element.matches("input,textarea,select") || element.isContentEditable ? "" : element.innerText) ||
      element.getAttribute("placeholder") ||
      element.getAttribute("alt") ||
      element.getAttribute("title") ||
      element.getAttribute("name") ||
      "").trim().replace(/\\s+/g, " ");
  };
  const identity = (element, label = name(element)) => JSON.stringify([element.id, element.type,
    element.getAttribute("role"), element.getAttribute("name"), element.href, label]);
`;

const READ_SCRIPT = (textLimit: number, elementLimit: number) => `(() => {
  ${ELEMENT_SCRIPT}
  // Keep a reverse lookup for this read only. DOM order never determines identity.
  const state = globalThis[key] ??= { ids: new WeakMap(), refs: new Map() };
  state.refs.clear();
  let counter = 0;
  const selector = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[contenteditable=true]";
  const elements = [];
  let truncated = false;
  for (const element of document.querySelectorAll(selector)) {
    if (elements.length >= ${elementLimit}) { truncated = true; break; }
    if (!visible(element)) continue;
    const label = name(element);
    const signature = identity(element, label);
    let entry = state.ids.get(element);
    if (!entry || entry.signature !== signature) {
      entry = { ref: "e${base64url(randomBytes(6))}-" + ++counter, signature };
      state.ids.set(element, entry);
    }
    const { ref } = entry;
    state.refs.set(ref, element);
    const tag = element.tagName.toLowerCase();
    const role = element.getAttribute("role") || (tag === "a" ? "link" : tag === "button" ? "button" : undefined);
    elements.push({
      ref,
      tag,
      ...(role ? { role } : {}),
      name: label.slice(0, 120),
      ...(tag === "a" && element.href ? { href: element.href } : {}),
      ...(disabled(element) ? { disabled: true } : {}),
    });
  }
  const body = document.body;
  const text = body ? body.innerText || "" : "";
  return {
    url: location.href,
    title: document.title,
    text: text.slice(0, ${textLimit}),
    textTruncated: text.length > ${textLimit},
    elements,
    elementsTruncated: truncated,
    readyState: document.readyState,
  };
})()`;

export async function readPage(
  link: CdpLink,
  tabId: number,
  options: {
    readonly textLimit?: number | undefined;
    readonly elementLimit?: number | undefined;
  } = {},
): Promise<PageRead> {
  const value = await evaluate<{
    url: string;
    title: string;
    text: string;
    textTruncated: boolean;
    elements: PageElement[];
    elementsTruncated: boolean;
  }>(
    link,
    tabId,
    READ_SCRIPT(
      options.textLimit ?? DEFAULT_READ_TEXT_LIMIT,
      options.elementLimit ?? DEFAULT_READ_ELEMENT_LIMIT,
    ),
    { contextId: await elementContext(link, tabId) },
  );
  return {
    url: value.url,
    title: value.title,
    text: value.text,
    textTruncated: value.textTruncated,
    elements: value.elements,
    elementsTruncated: value.elementsTruncated,
  };
}

export async function currentPage(
  link: CdpLink,
  tabId: number,
): Promise<{ url: string; title: string; readyState: string }> {
  return await evaluate<{ url: string; title: string; readyState: string }>(
    link,
    tabId,
    "({ url: location.href, title: document.title, readyState: document.readyState })",
  );
}

interface ElementTarget {
  readonly ref?: string | undefined;
  readonly selector?: string | undefined;
  readonly text?: string | undefined;
}

const TARGET_SCRIPT = (target: ElementTarget) => `
  ${ELEMENT_SCRIPT}
  const target = ${JSON.stringify(target)};
  let element;
  if (target.ref) {
    const state = globalThis[key];
    element = state?.refs.get(target.ref);
    if (!element?.isConnected || element.ownerDocument !== document ||
        state.ids.get(element)?.signature !== identity(element)) {
      return { error: "stale element ref. Call browser_ext_read again and use the new ref." };
    }
  } else {
    const selector = target.selector || "a,button,[role=button],[role=link],input[type=submit]";
    let matches = Array.from(document.querySelectorAll(selector)).filter(visible);
    if (!target.selector) {
      const wanted = target.text.trim().toLowerCase();
      const label = (item) => (item.innerText || name(item)).trim().toLowerCase();
      const exact = matches.filter((item) => label(item) === wanted);
      matches = exact.length ? exact : matches.filter((item) => label(item).includes(wanted));
    }
    if (matches.length !== 1) return { error: (matches.length ? "multiple matches" : "no matching element") +
      ". Call browser_ext_read and use a unique ref." };
    element = matches[0];
  }
  if (!visible(element)) return { error: "element is not visible" };
  if (disabled(element)) return { error: "element is disabled" };
`;

/** Dispatches a trusted mouse click at the element's centre. */
export async function clickElement(
  link: CdpLink,
  tabId: number,
  target: ElementTarget,
): Promise<{ url: string; title: string }> {
  const contextId = await elementContext(link, tabId);
  const box = await evaluate<{ x: number; y: number } | { error: string }>(
    link,
    tabId,
    `(() => {
      ${TARGET_SCRIPT(target)}
      element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const rect = element.getBoundingClientRect();
      const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
      const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
      if (!element.contains(document.elementFromPoint(x, y))) return { error: "element is covered" };
      return { x, y };
    })()`,
    { contextId },
  );
  if ("error" in box) throw new Error(`Cannot click: ${box.error}`);
  await link.sendCdp(tabId, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: box.x,
    y: box.y,
  });
  // Hover can reveal a menu or replace the control. Never press through it.
  const check = await evaluate<{ error?: string }>(
    link,
    tabId,
    `(() => {
      ${TARGET_SCRIPT(target)}
      const { x, y } = ${JSON.stringify(box)};
      return element.contains(document.elementFromPoint(x, y))
        ? {} : { error: "element moved or is covered. Call browser_ext_read again." };
    })()`,
    { contextId },
  );
  if (check.error) throw new Error(`Cannot click: ${check.error}`);
  await link.sendCdp(tabId, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: box.x,
    y: box.y,
    button: "left",
    clickCount: 1,
  });
  await link.sendCdp(tabId, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: box.x,
    y: box.y,
    button: "left",
    clickCount: 1,
  });
  return await currentPage(link, tabId);
}

/** Focuses the target, replaces its value, and optionally presses Enter. */
export async function typeInto(
  link: CdpLink,
  tabId: number,
  target: { readonly ref?: string | undefined; readonly selector?: string | undefined },
  text: string,
  options: { readonly clear?: boolean | undefined; readonly submit?: boolean | undefined } = {},
): Promise<{ url: string; title: string; value: string }> {
  const contextId = await elementContext(link, tabId);
  const field = `
    ${TARGET_SCRIPT(target)}
    const sensitive = /(?:^|\\s)(?:one-time-code|current-password|new-password|cc-\\S+)(?:\\s|$)/i;
    if (element.type === "password" || sensitive.test(element.autocomplete)) {
      return { error: "sensitive field. Call browser_ext_handoff." };
    }
    const editable = element.isContentEditable || element.localName === "textarea" ||
      (element.localName === "input" && ["text", "search", "tel", "url", "email", "number"].includes(element.type));
    if (!editable || element.readOnly || element.getAttribute("aria-readonly") === "true")
      return { error: "field is not editable" };
  `;
  const focus = await evaluate<{ error?: string }>(
    link,
    tabId,
    `(() => {
      ${field}
      element.focus();
      if (document.activeElement !== element) return { error: "field lost focus. Call browser_ext_read again." };
      if (${options.clear === true ? "true" : "false"}) {
        if (element.isContentEditable) window.getSelection().selectAllChildren(element);
        else element.select();
      }
      return {};
    })()`,
    { contextId },
  );
  if (focus.error) throw new Error(`Cannot type: ${focus.error}`);
  await link.sendCdp(tabId, "Input.insertText", { text });
  const result = await evaluate<{ value?: string; error?: string }>(
    link,
    tabId,
    `(() => {
      ${field}
      if (document.activeElement !== element) return { error: "field lost focus" };
      return { value: element.isContentEditable ? element.innerText : element.value };
    })()`,
    { contextId },
  ).catch((error: unknown) => recoverCommandFailure(error, { error: "page changed", value: "" }));
  if (options.submit) {
    if (result.error)
      throw new Error(
        `Text sent, Enter skipped: ${result.error}. Call browser_ext_read before continuing.`,
      );
    for (const type of ["keyDown", "keyUp"]) {
      await link.sendCdp(tabId, "Input.dispatchKeyEvent", {
        type,
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        ...(type === "keyDown" ? { text: "\r" } : {}),
      });
    }
  }
  const page = await currentPage(link, tabId);
  return { ...page, value: result.value ?? "" };
}

export async function captureScreenshot(
  link: CdpLink,
  tabId: number,
  options: { readonly fullPage?: boolean | undefined } = {},
): Promise<{ data: string; width?: number; height?: number }> {
  const shot = await link
    .sendCdp<{ data?: string }>(tabId, "Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      ...(options.fullPage ? { captureBeyondViewport: true } : {}),
    })
    .catch((error: unknown) => {
      throw cdpError("Page.captureScreenshot", error);
    });
  if (!shot.data) throw new Error("The browser returned no image.");
  return { data: shot.data };
}

export async function navigate(
  link: CdpLink,
  tabId: number,
  url: string,
  timeoutMs = NAVIGATION_TIMEOUT_MS,
): Promise<{ url: string; title: string }> {
  const result = await link
    .sendCdp<{ errorText?: string; frameId?: string }>(tabId, "Page.navigate", { url })
    .catch((error: unknown) => {
      throw cdpError("Page.navigate", error);
    });
  if (result.errorText) throw new Error(`Navigation failed: ${result.errorText}`);
  await waitForLoad(link, tabId, timeoutMs);
  return await currentPage(link, tabId);
}

/** Waits for the document to finish loading, or for the deadline. */
export async function waitForLoad(
  link: CdpLink,
  tabId: number,
  timeoutMs = NAVIGATION_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await evaluate<string>(link, tabId, "document.readyState").catch(
      (error: unknown) => recoverCommandFailure(error, "loading"),
    );
    if (state === "complete") return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
