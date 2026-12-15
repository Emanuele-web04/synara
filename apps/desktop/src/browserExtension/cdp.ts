// FILE: browserExtension/cdp.ts
// Purpose: Page primitives over one attached tab: read, navigate, click, type,
//          screenshot. Every action is a CDP command through the extension's
//          debugger attachment, so it acts on the real page the user sees.
// Layer: Desktop browser extension relay

import { setTimeout as delay } from "node:timers/promises";
import {
  BROWSER_EXTENSION_KEYS,
  BROWSER_EXTENSION_CHORDS,
} from "@synara/shared/browserExtensionTools";

import { base64url, randomBytes } from "./crypto.ts";
import { isJsonObject } from "./wire.ts";
import { ExtensionRpcError, type ExtensionLink } from "./link.ts";

export type CdpLink = Pick<ExtensionLink, "sendCdp"> & {
  readonly frameCache?: { mainFrameId?: string };
  readonly readSnapshot?: (expression: string) => Promise<PageRead | undefined>;
};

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
  readonly options?: readonly {
    readonly label: string;
    readonly value: string;
    readonly selected: boolean;
    readonly disabled: boolean;
  }[];
  readonly optionsTruncated?: boolean;
}

export interface PageCondition {
  readonly url?: string | undefined;
  readonly text: string | undefined;
  readonly selector: string | undefined;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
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
export async function elementContext(link: CdpLink, tabId: number): Promise<number> {
  // Cache only the main frame on its owned tab. Never reuse an execution
  // context ID across documents, even when the address hasn't changed.
  const isolate = async (frameId: string) => {
    const { executionContextId } = await link.sendCdp<{ executionContextId: number }>(
      tabId,
      "Page.createIsolatedWorld",
      { frameId, worldName: "synara-browser" },
    );
    if (!Number.isInteger(executionContextId)) throw new Error("Cannot inspect this document.");
    return executionContextId;
  };
  if (link.frameCache?.mainFrameId) {
    try {
      return await isolate(link.frameCache.mainFrameId);
    } catch (error) {
      // Only repeat frame discovery, never the action, on a replaced frame.
      if (
        !(error instanceof ExtensionRpcError) ||
        !/No frame for given id|Frame with the given id was not found/i.test(error.message)
      )
        throw error;
      delete link.frameCache.mainFrameId;
    }
  }
  const { frameTree } = await link.sendCdp<{ frameTree: { frame: { id: string } } }>(
    tabId,
    "Page.getFrameTree",
  );
  const frameId = frameTree.frame.id;
  const context = await isolate(frameId);
  if (link.frameCache) link.frameCache.mainFrameId = frameId;
  return context;
}

const ELEMENT_SCRIPT = `
  const key = Symbol.for("synara.browser.refs");
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility === "visible";
  };
  // Never request cross-origin frame access. Check the live document on
  // every use, including after a same-URL frame navigation.
  const childDocument = frame => {
    try {
      const doc = frame.contentDocument;
      if (!doc || !visible(frame) || doc.defaultView.origin !== origin) return;
      const url = new URL(doc.URL);
      if (!url.username && !url.password &&
          (url.origin === location.origin || ["about:blank","about:srcdoc"].includes(url.href))) return doc;
    } catch { /* Opaque sandbox or inaccessible child. */ }
  };
  let trees;
  const rootsForRead = () => {
    if (trees) return trees;
    trees = [document];
    for (const root of trees) {
      for (const node of root.querySelectorAll("*")) {
        if (node.shadowRoot) trees.push(node.shadowRoot);
        if (node.localName === "iframe" || node.localName === "frame") {
          const child = childDocument(node);
          if (child) trees.push(child);
        }
      }
    }
    return trees;
  };
  const query = selector => rootsForRead().flatMap(root=>Array.from(root.querySelectorAll(selector)));
  const frameOf = node => node.ownerDocument.defaultView?.frameElement;
  const live = node => {
    while (node.ownerDocument !== document) {
      const frame = frameOf(node);
      if (!frame?.isConnected || childDocument(frame) !== node.ownerDocument) return false;
      node = frame;
    }
    return true;
  };
  const focused = node => {
    while(node){
      const root=node.getRootNode();
      if(root.activeElement!==node) return false;
      node=root.host || frameOf(node);
    }
    return true;
  };
  const bounds = node => {
    let {x,y,width,height}=node.getBoundingClientRect();
    for(let frame=frameOf(node);frame;frame=frameOf(frame)){
      const box=frame.getBoundingClientRect();
      const sx=box.width/frame.offsetWidth, sy=box.height/frame.offsetHeight;
      x=box.left+(frame.clientLeft+x)*sx; y=box.top+(frame.clientTop+y)*sy;
      width*=sx; height*=sy;
    }
    return {x,y,width,height,left:x,top:y,right:x+width,bottom:y+height};
  };
  const hit = (node,x,y) => {
    const frames=[];
    for(let frame=frameOf(node);frame;frame=frameOf(frame))frames.unshift(frame);
    for(const target of [...frames,node]){
      let root=target.ownerDocument;
      let found=root.elementFromPoint(x,y);
      while(found && !target.contains(found) && found.shadowRoot){
        const deeper=found.shadowRoot.elementFromPoint(x,y);
        if(deeper===found) break;
        found=deeper;
      }
      if(!target.contains(found))return false;
      if(target===node)return true;
      const box=target.getBoundingClientRect();
      x=(x-box.left)*target.offsetWidth/box.width-target.clientLeft;
      y=(y-box.top)*target.offsetHeight/box.height-target.clientTop;
    }
    return false;
  };
  const disabled = (element) => element.matches(":disabled") || !!element.closest('[inert],[aria-disabled="true"]');
  const protectedField = (element) => element.type === "password" || element.type === "file" ||
    /(?:^|\\s)(?:one-time-code|current-password|new-password|cc-\\S+)(?:\\s|$)/i.test(element.autocomplete);
  const name = (element) => {
    const labelledBy = element.getAttribute("aria-labelledby")?.split(/\\s+/)
      .map((id) => element.getRootNode().getElementById(id)?.textContent).join(" ").trim();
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

const READ_SCRIPT = (
  textLimit: number,
  elementLimit: number,
  textOffset: number,
  elementOffset: number,
  waitFor?: PageCondition,
  find?: string,
) => `(() => {
  ${ELEMENT_SCRIPT}
  const targetUrl = ${JSON.stringify(waitFor?.url ?? null)};
  if (targetUrl && location.href !== targetUrl) return null;
  const needle = ${JSON.stringify(find?.toLowerCase() ?? "")};
  const allText = rootsForRead().map(root=>root.body?.innerText).filter(Boolean).join("\\n");
  const text=needle?allText.split("\\n").filter(line=>line.toLowerCase().includes(needle)).join("\\n"):allText;
  const expected = ${JSON.stringify(waitFor?.text ?? null)};
  const required = ${JSON.stringify(waitFor?.selector ?? null)};
  if (expected && !text.includes(expected)) return null;
  if (required && !query(required).some(visible)) return null;
  // Refs outlive one read: a page-wide re-read keeps them, so an agent does not
  // have to read again between two steps of the same task. Navigation replaces the
  // document and with it this world, and dead or detached nodes are pruned here.
  const state = globalThis[key] ??= { ids: new WeakMap(), refs: new Map() };
  for (const [held, weak] of state.refs) {
    const element = weak.deref();
    if (!element || !element.isConnected) state.refs.delete(held);
  }
  if (state.refs.size > ${elementLimit} * 8 + 500) state.refs.clear();
  let counter = 0;
  const selector = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[role=slider],[role=option],[role=treeitem],[role=gridcell],[draggable=true],[contenteditable=true]";
  const elements = [];
  let remainingOptions = 100;
  let skip = ${elementOffset};
  let truncated = false;
  for (const element of query(selector)) {
    if (!visible(element)) continue;
    if (needle && !name(element).toLowerCase().includes(needle))continue;
    if (skip > 0) { skip--; continue; }
    if (elements.length >= ${elementLimit}) { truncated = true; break; }
    const label = name(element);
    const signature = identity(element, label);
    let entry = state.ids.get(element);
    if (!entry || entry.signature !== signature) {
      entry = { ref: "e${base64url(randomBytes(6))}-" + ++counter, signature };
      state.ids.set(element, entry);
    }
    const { ref } = entry;
    state.refs.set(ref, new WeakRef(element));
    const tag = element.tagName.toLowerCase();
    const role = element.getAttribute("role") || (tag === "a" ? "link" : tag === "button" ? "button" : undefined);
    const options = [];
    if (tag === "select" && !protectedField(element)) {
      for (const option of element.options) {
        if (!remainingOptions || options.length === 50) break;
        if (option.label.length > 120 || option.value.length > 120) continue;
        remainingOptions--;
        options.push({ label: option.label, value: option.value,
          selected: option.selected, disabled: disabled(option) });
      }
    }
    elements.push({
      ref,
      tag,
      ...(role ? { role } : {}),
      name: label.slice(0, 120),
      ...(tag === "a" && element.href ? { href: element.href } : {}),
      ...(disabled(element) ? { disabled: true } : {}),
      ...(tag === "select" && !protectedField(element) ? { options, optionsTruncated: options.length < element.options.length } : {}),
    });
  }
  return {
    url: location.href,
    title: document.title,
    text: text.slice(${textOffset}, ${textOffset + textLimit}),
    textTruncated: text.length > ${textOffset + textLimit},
    elements,
    elementsTruncated: truncated,
  };
})()`;

export async function readPage(
  link: CdpLink,
  tabId: number,
  options: {
    readonly textLimit?: number | undefined;
    readonly textOffset?: number | undefined;
    readonly elementOffset?: number | undefined;
    readonly elementLimit?: number | undefined;
    readonly waitFor?: PageCondition;
    readonly find?: string | undefined;
  } = {},
): Promise<PageRead> {
  const { waitFor, textOffset = 0, elementOffset = 0 } = options;
  if (![textOffset, elementOffset].every((offset) => Number.isSafeInteger(offset) && offset >= 0))
    throw new Error("Use a nonnegative integer for textOffset and elementOffset.");
  const deadline = Date.now() + (waitFor?.timeoutMs ?? 0);
  if (
    (options.textLimit !== undefined && (options.textLimit < 500 || options.textLimit > 60000)) ||
    (options.elementLimit !== undefined &&
      (options.elementLimit < 10 || options.elementLimit > 500))
  )
    throw new Error("Use textLimit 500–60000 and elementLimit 10–500.");
  const script = READ_SCRIPT(
    options.textLimit ?? DEFAULT_READ_TEXT_LIMIT,
    options.elementLimit ?? DEFAULT_READ_ELEMENT_LIMIT,
    textOffset,
    elementOffset,
    waitFor,
    options.find,
  );
  if (!waitFor && link.readSnapshot) {
    const snapshot = await link.readSnapshot(script);
    if (snapshot) return snapshot;
  }
  // Only a matching read publishes refs. Never retry input while waiting for its result.
  do {
    try {
      const page = await evaluate<PageRead | null>(link, tabId, script, {
        contextId: await elementContext(link, tabId),
      });
      waitFor?.signal.throwIfAborted();
      if (page) return page;
      if (!waitFor) throw new Error("The browser did not return a page.");
    } catch (error) {
      if (
        !waitFor ||
        !(error instanceof Error) ||
        !/Cannot find context|Execution context was destroyed|No frame for given id/i.test(
          error.message,
        )
      )
        throw error;
    }
    if (Date.now() >= deadline) break;
    await delay(Math.min(150, deadline - Date.now()), undefined, { signal: waitFor.signal });
  } while (Date.now() < deadline);
  throw new Error(
    "Timed out waiting for the page. Call synara_browser_read to check its current state.",
  );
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
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly ref?: string | undefined;
  readonly selector?: string | undefined;
  readonly text?: string | undefined;
}

export const TARGET_SCRIPT = (target: ElementTarget) => `
  ${ELEMENT_SCRIPT}
  const target = ${JSON.stringify(target)};
  let element;
  if(target.x!==undefined){
    element=document.elementFromPoint(target.x,target.y);
    while(element?.shadowRoot){
      const inner=element.shadowRoot.elementFromPoint(target.x,target.y);
      if(!inner||element===inner)break;
      element=inner;
    }
    if(!element||element.matches("iframe,frame,object,embed")||protectedField(element)||element.closest("label")?.control&&protectedField(element.closest("label").control))return {error:"Unavailable or protected coordinate target."};
  }else if (target.ref) {
    const state = globalThis[key];
    element = state?.refs.get(target.ref)?.deref();
    if (!element || !element.isConnected || !live(element) ||
        state.ids.get(element)?.signature !== identity(element)) {
      return { error: "this ref is stale. The page changed since it was read: call synara_browser_read again and use the new ref." };
    }
  } else {
    const selector = target.selector || "a,button,[role=button],[role=link],input[type=submit]";
    let matches = Array.from(query(selector)).filter(visible);
    if (!target.selector) {
      const wanted = target.text.trim().toLowerCase();
      const label = (item) => (item.innerText || name(item)).trim().toLowerCase();
      const exact = matches.filter((item) => label(item) === wanted);
      matches = exact.length ? exact : matches.filter((item) => label(item).includes(wanted));
    }
    if (matches.length !== 1) return { error: (matches.length ? "multiple matches" : "no matching element") +
      ". Call synara_browser_read and use a unique ref." };
    element = matches[0];
  }
  if (!visible(element)) return { error: "element is not visible" };
  if (disabled(element)) return { error: "element is disabled" };
`;

const HIT_SCRIPT = (target: ElementTarget, scroll: boolean) => `
  ${TARGET_SCRIPT(target)}
  if (${scroll} && target.x===undefined) element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const rect = bounds(element);
  const x = target.x??(Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
  const y = target.y??(Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
  if (!hit(element,x,y)) return { error: "element is covered or outside the viewport" };
`;

export type ElementAction =
  | { kind: "hover" }
  | { kind: "scroll"; deltaY: number }
  | { kind: "press"; key: string }
  | { kind: "select"; value: string | readonly string[] }
  | { kind: "drag"; toRef: string };

async function dispatchKey(
  link: CdpLink,
  release: CdpLink,
  tabId: number,
  code: keyof typeof BROWSER_EXTENSION_KEYS,
  modifiers = 0,
): Promise<void> {
  const key = code === "Space" ? " " : code;
  const text = code === "Enter" ? "\r" : code === "Space" ? " " : "";
  const event = {
    key,
    code,
    ...(modifiers ? { modifiers } : {}),
    windowsVirtualKeyCode: BROWSER_EXTENSION_KEYS[code],
  };
  await link.sendCdp(tabId, "Input.dispatchKeyEvent", {
    ...event,
    type: text && !modifiers ? "keyDown" : "rawKeyDown",
    ...(text && !modifiers ? { text } : {}),
  });
  await release.sendCdp(tabId, "Input.dispatchKeyEvent", { ...event, type: "keyUp" });
}

/** A single targeted input, never a shortcut or a key sent to whichever field has focus. */
export async function actOnElement(
  link: CdpLink,
  release: CdpLink,
  tabId: number,
  ref: string,
  action: ElementAction,
): Promise<void> {
  if (
    action.kind === "press" &&
    !Object.hasOwn(BROWSER_EXTENSION_KEYS, action.key) &&
    !BROWSER_EXTENSION_CHORDS.some((key) => action.key === key)
  ) {
    throw new Error("Unsupported key. Use one of the listed keys or combinations.");
  }
  const contextId = await elementContext(link, tabId);
  const run = async <T>(target: string, body: string, scroll = true) => {
    const result = await evaluate<T & { error?: string }>(
      link,
      tabId,
      `(() => {
      ${HIT_SCRIPT({ ref: target }, scroll)}
      if (protectedField(element)) return { error: "sensitive field. Call synara_browser_handoff." };
      ${body}
    })()`,
      { contextId },
    );
    if (result.error) throw new Error(`Cannot ${action.kind}: ${result.error}`);
    return result;
  };
  if (action.kind === "hover") {
    const { x, y } = await run<{ x: number; y: number }>(ref, "return { x, y };");
    await link.sendCdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    return;
  }
  if (action.kind === "scroll") {
    const result = await evaluate<{ error?: string }>(
      link,
      tabId,
      `(() => {
      ${ref ? HIT_SCRIPT({ ref }, false) : "const element = document.scrollingElement;"}
      if (!element) return { error: "no scrolling area" };
      let container = element;
      while (container && container !== document.scrollingElement &&
        (container.scrollHeight <= container.clientHeight || !/^(auto|scroll|overlay)$/.test(getComputedStyle(container).overflowY)))
        container = container.parentElement;
      if (!container) return { error: "no scrolling area" };
      container.scrollBy({top: ${JSON.stringify(action.deltaY)}, behavior:"instant"});
      return {};
    })()`,
      { contextId },
    );
    if (result.error) throw new Error(`Cannot scroll: ${result.error}`);
    return;
  }
  if (action.kind === "select") {
    await run(
      ref,
      `
      const requested=${JSON.stringify(action.value)};
      const wanted=Array.isArray(requested)?requested:[requested];
      if(element.localName!=="select"||(!element.multiple&&Array.isArray(requested)))return {error:"Use values only for a multi-select."};
      const chosen=new Set();
      for(const value of wanted){
        const matches=Array.from(element.options).filter(option=>option.value===value||option.label===value);
        if(matches.length!==1)return {error:"no unique option. Check synara_browser_read for the available choices."};
        const option=matches[0];
        if(disabled(option)||option.closest("[hidden]")||getComputedStyle(option).display==="none")return {error:"option is disabled or hidden"};
        chosen.add(option);
      }
      if(Array.from(element.options).some(option=>option.selected!==chosen.has(option))){
        for(const option of element.options)option.selected=chosen.has(option);
        element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return {};
    `,
    );
    return;
  }
  if (action.kind === "press") {
    await run(
      ref,
      `
      element.focus();
      return {};
    `,
    );
    // A focus handler can replace the control or redirect focus before keydown.
    await run(
      ref,
      `
      if (!focused(element)) return { error: "focus changed. Call synara_browser_read again." };
      return {};
    `,
      false,
    );
    const [first, second] = action.key.split("+");
    const modifiers = second ? (first === "Shift" ? 8 : first === "Meta" ? 4 : 2) : 0;
    await dispatchKey(
      link,
      release,
      tabId,
      (second ?? first) as keyof typeof BROWSER_EXTENSION_KEYS,
      modifiers,
    );
    return;
  }

  // Pointer drags stay in one viewport. Scrolling between endpoint checks can
  // put an unrelated control under the pointer.
  const point = (target: string) =>
    run<{ x: number; y: number }>(
      target,
      `
      if (element.closest("a[href],input,textarea,select,[contenteditable=true]"))
        return { error: "use a pointer handle and a drop target" };
      return { x, y };
    `,
      false,
    );
  const from = await point(ref);
  const to = await point(action.toRef);
  if (Math.hypot(to.x - from.x, to.y - from.y) < 5)
    throw new Error("Choose separate drag endpoints to avoid a click.");
  const mouse = (cdp: CdpLink, type: string, position: { x: number; y: number }, down: boolean) =>
    cdp.sendCdp(tabId, "Input.dispatchMouseEvent", {
      type,
      ...position,
      button: "left",
      buttons: down ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  await mouse(link, "mouseMoved", from, false);
  const verify = async (target: string, position: { x: number; y: number }) => {
    const current = await point(target);
    if (current.x !== position.x || current.y !== position.y)
      throw new Error("Drag target moved. Call synara_browser_read again.");
  };
  await verify(ref, from);
  await verify(action.toRef, to);
  await mouse(link, "mousePressed", from, true);
  let drop = false;
  try {
    for (let step = 1; step <= 5; step++) {
      await mouse(
        link,
        "mouseMoved",
        {
          x: from.x + ((to.x - from.x) * step) / 5,
          y: from.y + ((to.y - from.y) * step) / 5,
        },
        true,
      );
    }
    await verify(action.toRef, to);
    drop = true;
  } finally {
    await mouse(release, "mouseReleased", drop ? to : { x: -1, y: -1 }, false);
  }
}

/** Dispatches a trusted mouse click at the element's centre. */
export async function clickElement(
  link: CdpLink,
  tabId: number,
  target: ElementTarget,
  release: CdpLink,
  signal?: AbortSignal,
): Promise<{ url: string; title: string }> {
  const contextId = await elementContext(link, tabId);
  const clickKey = base64url(randomBytes(12));
  const box = await evaluate<{ x: number; y: number } | { error: string }>(
    link,
    tabId,
    `(() => {
      ${HIT_SCRIPT(target, true)}
      globalThis[Symbol.for("synara.pendingClick")]={key:${JSON.stringify(clickKey)},node:new WeakRef(element)};
      return { x, y };
    })()`,
    { contextId },
  );
  if ("error" in box) throw new Error(`Cannot click: ${box.error}`);
  const motion = link.sendCdp(tabId, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: box.x,
    y: box.y,
  });
  // Chromium may withhold the move acknowledgement in a background tab
  // until down flushes its event queue. Never skip the hit test or retry input.
  // Promise.race also observes a late rejection after the bounded wait.
  await Promise.race([motion, delay(32, undefined, { ref: false, signal })]);
  // Hover can reveal a menu or replace the control. Never press through it.
  const check = await evaluate<{ error?: string }>(
    link,
    tabId,
    `(() => {
      ${TARGET_SCRIPT(target)}
      const { x, y } = ${JSON.stringify(box)};
      const pending=globalThis[Symbol.for("synara.pendingClick")];
      return pending?.key===${JSON.stringify(clickKey)} && pending.node.deref()===element && hit(element,x,y)
        ? {} : { error: "element moved or is covered. Call synara_browser_read again." };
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
  // A cancellation after mouse-down must not leave the button pressed.
  // Release off the page when cancelled, still checking ownership and policy.
  await release.sendCdp(tabId, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: signal?.aborted ? -1 : box.x,
    y: signal?.aborted ? -1 : box.y,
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
  options: { readonly clear?: boolean | undefined; readonly submit?: boolean | undefined },
  release: CdpLink,
): Promise<{ url: string; title: string; value: string }> {
  const contextId = await elementContext(link, tabId);
  const field = `
    ${TARGET_SCRIPT(target)}
    if (protectedField(element)) {
      return { error: "sensitive field. Call synara_browser_handoff." };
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
      if (!focused(element)) return { error: "field lost focus. Call synara_browser_read again." };
      if (${options.clear === true ? "true" : "false"}) {
        if (element.isContentEditable) element.ownerDocument.getSelection().selectAllChildren(element);
        else element.select();
      }
      return {};
    })()`,
    { contextId },
  );
  if (focus.error) throw new Error(`Cannot type: ${focus.error}`);
  // Focus and selection handlers may replace the field, change its type or
  // transfer focus. Check the current document again before inserting text.
  const focused = await evaluate<{ error?: string }>(
    link,
    tabId,
    `(()=>{
    ${field}
    if(!focused(element)) return {error:"field lost focus"};
    return {};
  })()`,
    { contextId },
  );
  if (focused.error) throw new Error(`Cannot type: ${focused.error}`);
  await link.sendCdp(tabId, "Input.insertText", { text });
  const result = await evaluate<{ value?: string; error?: string }>(
    link,
    tabId,
    `(() => {
      ${field}
      if (!focused(element)) return { error: "field lost focus" };
      return { value: element.isContentEditable ? element.innerText : element.value };
    })()`,
    { contextId },
  ).catch((error: unknown) => recoverCommandFailure(error, { error: "page changed", value: "" }));
  if (options.submit) {
    if (result.error)
      throw new Error(
        `Text sent, Enter skipped: ${result.error}. Call synara_browser_read before continuing.`,
      );
    await dispatchKey(link, release, tabId, "Enter");
  }
  const page = await currentPage(link, tabId);
  return { ...page, value: result.value ?? "" };
}

/**
 * Attaches already-granted files to one `input[type=file]`. The field is resolved
 * in the isolated world, handed to Chrome by object id, and read back: the call
 * reports what the page actually holds, never what was merely requested.
 */
export async function uploadFiles(
  link: CdpLink,
  tabId: number,
  target: ElementTarget,
  files: readonly string[],
): Promise<{ names: readonly string[] }> {
  if (files.length === 0) throw new Error("Cannot attach: no files were given.");
  const contextId = await elementContext(link, tabId);
  const check = await evaluate<{ error?: string; file?: boolean }>(
    link,
    tabId,
    `(() => {
      ${TARGET_SCRIPT(target)}
      if (element.localName !== "input" || element.type !== "file")
        return { error: "that is not a file input. Read the page and use the field the form attaches files to." };
      if (!element.multiple && ${files.length} > 1)
        return { error: "this file input accepts a single file." };
      return { file: true };
    })()`,
    { contextId },
  );
  if (check.error) throw new Error(`Cannot attach: ${check.error}`);
  const handle = await link
    .sendCdp<{
      result?: { objectId?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(tabId, "Runtime.evaluate", {
      expression: `(() => {
        ${TARGET_SCRIPT(target)}
        return element;
      })()`,
      contextId,
      returnByValue: false,
      awaitPromise: true,
      userGesture: true,
    })
    .catch((error: unknown) => {
      throw cdpError("Runtime.evaluate", error);
    });
  if (handle.exceptionDetails) {
    throw new Error(
      `Cannot attach: ${
        handle.exceptionDetails.exception?.description ??
        handle.exceptionDetails.text ??
        "the field could not be resolved"
      }`.slice(0, 500),
    );
  }
  const objectId = handle.result?.objectId;
  if (objectId === undefined) throw new Error("Cannot attach: the field could not be resolved.");
  try {
    await link
      .sendCdp(tabId, "DOM.setFileInputFiles", { files: [...files], objectId })
      .catch((error: unknown) => {
        throw cdpError("DOM.setFileInputFiles", error);
      });
  } finally {
    await link.sendCdp(tabId, "Runtime.releaseObject", { objectId }).catch(() => undefined);
  }
  // A page that re-rendered between the two reads cannot report what it holds;
  // say so instead of claiming the attachment succeeded.
  const applied = await evaluate<{ error?: string; names?: string[] }>(
    link,
    tabId,
    `(() => {
      ${TARGET_SCRIPT(target)}
      return { names: Array.from(element.files ?? []).map((file) => file.name) };
    })()`,
    { contextId },
  );
  if (applied.error) {
    throw new Error(
      `Attached, but the page changed before it could be read back: ${applied.error}`,
    );
  }
  return { names: applied.names ?? [] };
}

export async function uploadFromChooser(
  link: CdpLink,
  release: CdpLink,
  browser: ExtensionLink,
  tabId: number,
  target: ElementTarget,
  files: readonly string[],
  signal?: AbortSignal,
) {
  if (!browser.profile.capabilities.has("chooser"))
    throw new Error("Reload the updated extension for file pickers.");
  const contextId = await elementContext(link, tabId);
  let node: number | undefined;
  let multiple = false;
  const unsubscribe = browser.subscribe((_, event) => {
    if (
      event.method !== "debugger.event" ||
      event.params.tabId !== tabId ||
      event.params.method !== "Page.fileChooserOpened"
    )
      return;
    const params = event.params.params;
    if (
      !isJsonObject(params) ||
      params.frameId !== link.frameCache?.mainFrameId ||
      typeof params.backendNodeId !== "number"
    )
      return;
    node = params.backendNodeId;
    multiple = params.mode === "selectMultiple";
  });
  try {
    await link.sendCdp(tabId, "Page.setInterceptFileChooserDialog", { enabled: true });
    await clickElement(link, tabId, target, release, signal);
    for (let attempt = 0; attempt < 40; attempt++) {
      if (node) break;
      await delay(50, undefined, { signal });
    }
    if (!node || (!multiple && files.length > 1))
      throw new Error("No matching main-frame file picker opened.");
    const { object } = await link.sendCdp<{ object: { objectId?: string } }>(
      tabId,
      "DOM.resolveNode",
      { backendNodeId: node, executionContextId: contextId },
    );
    if (!object.objectId) throw new Error("The file input is unavailable.");
    const { objectId } = object;
    try {
      const inspect = async () => {
        const response = await link.sendCdp<{ result: { value?: string[] } }>(
          tabId,
          "Runtime.callFunctionOn",
          {
            objectId,
            returnByValue: true,
            functionDeclaration:
              "function(){if(this.ownerDocument===document && this.isConnected && this.localName==='input' && this.type==='file' && !this.disabled)return Array.from(this.files,file=>file.name)}",
          },
        );
        if (!Array.isArray(response.result.value)) throw new Error("The file picker changed.");
        return response.result.value;
      };
      await inspect();
      await link.sendCdp(tabId, "DOM.setFileInputFiles", { objectId, files });
      return { names: await inspect() };
    } finally {
      await release.sendCdp(tabId, "Runtime.releaseObject", { objectId }).catch(() => undefined);
    }
  } finally {
    unsubscribe();
    await release
      .sendCdp(tabId, "Page.setInterceptFileChooserDialog", { enabled: false })
      .catch(() => undefined);
  }
}

export interface ScreenshotOptions {
  readonly fullPage?: boolean | undefined;
  readonly ref?: string | undefined;
  readonly selector?: string | undefined;
  readonly clip?: unknown;
}

interface ScreenshotClip {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

function screenshotRegion(options: ScreenshotOptions): string {
  const { ref, selector, clip, fullPage } = options;
  const targets = [ref, selector, clip].filter((value) => value !== undefined);
  if (!targets.length)
    return fullPage
      ? "const rect = { x: -scrollX, y: -scrollY, width: Math.max(innerWidth, document.documentElement.scrollWidth), height: Math.max(innerHeight, document.documentElement.scrollHeight) };"
      : "const rect = { x: 0, y: 0, width: innerWidth, height: innerHeight };";
  if (fullPage || targets.length !== 1) {
    throw new Error("Choose only one of fullPage, ref, selector or clip.");
  }
  if (clip !== undefined) {
    const fields = ["x", "y", "width", "height"];
    if (
      !clip ||
      typeof clip !== "object" ||
      Array.isArray(clip) ||
      Object.keys(clip).length !== fields.length ||
      !fields.every((key) => Number.isFinite((clip as Record<string, unknown>)[key]))
    ) {
      throw new Error("A clip needs numeric x, y, width and height.");
    }
    return `const rect = ${JSON.stringify(clip)};`;
  }
  return `
    ${TARGET_SCRIPT({ ref, selector })}
    if (scroll) element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    const rect = bounds(element);
    if (!hit(element, rect.x + rect.width / 2, rect.y + rect.height / 2))
      return { error: "element is covered" };
  `;
}

// Resolve in the same isolated document on both sides of the capture. A navigation,
// a moved target or a newly exposed password must discard the image.
async function screenshotClip(
  link: CdpLink,
  tabId: number,
  contextId: number,
  region: string,
  zoom: number,
  scroll: boolean,
  fullPage: boolean,
): Promise<ScreenshotClip> {
  const result = await evaluate<ScreenshotClip | { error: string }>(
    link,
    tabId,
    `(() => {
      const scroll = ${scroll};
      ${region}
      const { x, y, width, height } = rect;
      if (visualViewport.scale !== 1 || (!${fullPage} && (x < 0 || y < 0 || width <= 0 || height <= 0 ||
          x + width > innerWidth || y + height > innerHeight)))
        return { error: "capture must fit inside the visible viewport" };
      const sensitive = /(?:^|\\s)(?:one-time-code|current-password|new-password|cc-\\S+)(?:\\s|$)/i;
      // A component can put a login field or a payment frame inside its own shadow root.
      const roots = [document];
      for (const root of roots) {
        for (const node of root.querySelectorAll("*")) {
          if (node.shadowRoot) roots.push(node.shadowRoot);
        }
        for (const field of root.querySelectorAll("input, [autocomplete], iframe, frame, object, embed")) {
          if (field.type !== "password" && field.type !== "file" &&
              !sensitive.test(field.getAttribute("autocomplete")) &&
              !field.matches("iframe, frame, object, embed")) continue;
          const box = field.getBoundingClientRect();
          if (box.width && box.height && box.left < x + width && box.right > x &&
              box.top < y + height && box.bottom > y)
            return { error: "region overlaps a protected field or embedded document. Call synara_browser_handoff." };
        }
      }
      // CDP uses page coordinates in device-independent pixels. Round inward.
      const left = Math.ceil((scrollX + x) * ${zoom});
      const top = Math.ceil((scrollY + y) * ${zoom});
      const right = Math.floor((scrollX + x + width) * ${zoom});
      const bottom = Math.floor((scrollY + y + height) * ${zoom});
      if (right <= left || bottom <= top) return { error: "capture region is too small" };
      return { x: left, y: top, width: right - left, height: bottom - top, scale: 1 / devicePixelRatio };
    })()`,
    { contextId },
  );
  if ("error" in result) throw new Error(`Cannot capture: ${result.error}`);
  return result;
}

export async function captureScreenshot(
  link: CdpLink,
  tabId: number,
  options: ScreenshotOptions = {},
  format: "png" | "webp" = "png",
): Promise<{ data: string; width?: number; height?: number }> {
  const capture = async (clip?: ScreenshotClip) => {
    const shot = await link
      .sendCdp<{ data?: string }>(tabId, "Page.captureScreenshot", {
        format,
        ...(format === "webp" ? { quality: 78 } : {}),
        fromSurface: true,
        ...(clip ? { clip, captureBeyondViewport: false } : {}),
        ...(options.fullPage ? { captureBeyondViewport: true } : {}),
      })
      .catch((error: unknown) => {
        throw cdpError("Page.captureScreenshot", error);
      });
    if (!shot.data) throw new Error("The browser returned no image.");
    return shot.data;
  };
  const region = screenshotRegion(options);

  const contextId = await elementContext(link, tabId);
  const { cssVisualViewport } = await link.sendCdp<{ cssVisualViewport: { zoom?: number } }>(
    tabId,
    "Page.getLayoutMetrics",
  );
  const zoom = cssVisualViewport.zoom ?? 1;
  const fullPage = options.fullPage === true;
  const targeted =
    options.ref !== undefined || options.selector !== undefined || options.clip !== undefined;
  const clip = await screenshotClip(link, tabId, contextId, region, zoom, true, fullPage);
  const data = await capture(targeted || fullPage ? clip : undefined);
  const after = await screenshotClip(link, tabId, contextId, region, zoom, false, fullPage);
  if (JSON.stringify(clip) !== JSON.stringify(after)) {
    throw new Error("The capture region changed. Call synara_browser_read again.");
  }
  if (!targeted && !fullPage) return { data };
  // Refuse a browser that ignored the clip, even if it returned a valid image.
  const header = Buffer.from(data.slice(0, 32), "base64");
  if (
    header.length !== 24 ||
    header.toString("ascii", 12, 16) !== "IHDR" ||
    Math.abs(header.readUInt32BE(16) - clip.width / zoom) >= 1 ||
    Math.abs(header.readUInt32BE(20) - clip.height / zoom) >= 1
  ) {
    throw new Error("The browser did not return the requested screenshot region.");
  }
  return { data };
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
  return await waitForLoad(link, tabId, timeoutMs);
}

/** Waits for the document to finish loading, or for the deadline. */
export async function waitForLoad(
  link: CdpLink,
  tabId: number,
  timeoutMs = NAVIGATION_TIMEOUT_MS,
  skipInitialBlank = false,
): ReturnType<typeof currentPage> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // A freshly created tab can report a complete about:blank document before navigation.
    const page = await currentPage(link, tabId).catch((error: unknown) =>
      recoverCommandFailure(error, undefined),
    );
    if (page?.readyState === "complete" && (!skipInitialBlank || page.url !== "about:blank"))
      return page;
    await delay(Math.min(100, Math.max(1, deadline - Date.now())));
  }
  return await currentPage(link, tabId);
}
