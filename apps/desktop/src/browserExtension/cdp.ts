// FILE: browserExtension/cdp.ts
// Purpose: Page primitives over one attached tab: read, navigate, click, type,
//          screenshot. Every action is a CDP command through the extension's
//          debugger attachment, so it acts on the real page the user sees.
// Layer: Desktop browser extension relay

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
  options: { readonly awaitPromise?: boolean } = {},
): Promise<T> {
  const response = await link
    .sendCdp<{
      result?: { value?: unknown; description?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(tabId, "Runtime.evaluate", {
      expression,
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

const READ_SCRIPT = (textLimit: number, elementLimit: number) => `(() => {
  const refs = (window.__synaraRefs instanceof Map ? window.__synaraRefs : new Map());
  window.__synaraRefs = refs;
  refs.clear();
  let counter = 0;
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const name = (element) =>
    (element.getAttribute("aria-label") ||
      element.innerText ||
      element.value ||
      element.getAttribute("placeholder") ||
      element.getAttribute("alt") ||
      element.getAttribute("title") ||
      "").trim().replace(/\\s+/g, " ").slice(0, 120);
  const selector = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[contenteditable=true]";
  const elements = [];
  let truncated = false;
  for (const element of document.querySelectorAll(selector)) {
    if (elements.length >= ${elementLimit}) { truncated = true; break; }
    if (!visible(element)) continue;
    counter += 1;
    const ref = "e" + counter;
    refs.set(ref, element);
    const tag = element.tagName.toLowerCase();
    const role = element.getAttribute("role") || (tag === "a" ? "link" : tag === "button" ? "button" : undefined);
    elements.push({
      ref,
      tag,
      ...(role ? { role } : {}),
      name: name(element),
      ...(tag === "a" && element.href ? { href: element.href } : {}),
      ...(element.disabled ? { disabled: true } : {}),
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

/** Dispatches a trusted mouse click at the element's centre. */
export async function clickElement(
  link: CdpLink,
  tabId: number,
  target: {
    readonly ref?: string | undefined;
    readonly selector?: string | undefined;
    readonly text?: string | undefined;
  },
): Promise<{ url: string; title: string }> {
  const select = JSON.stringify(target);
  const box = await evaluate<{ x: number; y: number } | { error: string }>(
    link,
    tabId,
    `(() => {
      const target = ${select};
      let element;
      if (target.ref) element = window.__synaraRefs instanceof Map ? window.__synaraRefs.get(target.ref) : undefined;
      else if (target.selector) element = document.querySelector(target.selector);
      else if (target.text) {
        const wanted = target.text.trim().toLowerCase();
        element = Array.from(document.querySelectorAll("a,button,[role=button],[role=link],input[type=submit]"))
          .find((candidate) => ((candidate.innerText || candidate.value || "").trim().toLowerCase().includes(wanted)));
      }
      if (!element) return { error: "no matching element" };
      element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return { error: "element is not visible" };
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
  );
  if ("error" in box) throw new Error(`Cannot click: ${box.error}`);
  await link.sendCdp(tabId, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: box.x,
    y: box.y,
  });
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
  const focus = await evaluate<{ ok: true; value: string } | { error: string }>(
    link,
    tabId,
    `(() => {
      const target = ${JSON.stringify(target)};
      const element = target.ref
        ? (window.__synaraRefs instanceof Map ? window.__synaraRefs.get(target.ref) : undefined)
        : document.querySelector(target.selector);
      if (!element) return { error: "no matching element" };
      element.focus();
      if (${options.clear === true ? "true" : "false"}) {
        if ("value" in element) element.value = "";
        else if (element.isContentEditable) element.textContent = "";
      }
      return { ok: true, value: "value" in element ? String(element.value ?? "") : "" };
    })()`,
  );
  if ("error" in focus) throw new Error(`Cannot type: ${focus.error}`);
  await link.sendCdp(tabId, "Input.insertText", { text });
  if (options.submit) {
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
  const value = await evaluate<string>(
    link,
    tabId,
    `(() => {
      const target = ${JSON.stringify(target)};
      const element = target.ref
        ? (window.__synaraRefs instanceof Map ? window.__synaraRefs.get(target.ref) : undefined)
        : document.querySelector(target.selector);
      return element && "value" in element ? String(element.value ?? "") : "";
    })()`,
  ).catch((error: unknown) => recoverCommandFailure(error, ""));
  return { ...page, value: typeof value === "string" ? value : "" };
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
