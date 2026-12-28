import "../../index.css";

import type { ProjectId, ResolvedKeybindingsConfig, ThreadId } from "@synara/contracts";
import { ThreadId as ThreadIdSchema } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { useComposerDraftStore } from "~/composerDraftStore";
import {
  takeComposerActionRequest,
  useComposerActionRequestStore,
} from "~/composerActionRequestStore";
import { useComposerFocusRequestStore } from "~/composerFocusRequestStore";
import {
  INFINITY_CELL_HEIGHT,
  INFINITY_CELL_WIDTH,
  INFINITY_MAX_ZOOM,
  INFINITY_MIN_ZOOM,
  activeInfinityDesktop,
  centreInfinityCamera,
  fitAllInfinityCamera,
  infinityCellVisibleShare,
  infinityCellWidth,
  infinityMetrics,
  zoomToInfinityPaneCamera,
  type InfinityCamera,
} from "~/infinity.logic";
import { useInfinitySelectionStore } from "~/infinitySelection";
import { openThreadInInfinity, useInfinityStore } from "~/infinityStore";
import { selectRightDockState, useRightDockStore } from "~/rightDockStore";
import { subscribeShortcutsDialogRequests } from "~/shortcutsDialogRequest";
import { ensureHomeChatProject } from "~/lib/chatProjects";
import { hasOpenDismissibleOverlay } from "~/lib/editableEventTarget";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { useStore } from "~/store";
import type { DeferredChatView } from "../chat/ChatThreadSurfacePrimitives";
import { ToastProvider, toastManager } from "../ui/toast";
import { INFINITY_INSPECTOR_WIDTH_STORAGE_KEY } from "./InfinityInspector";
import { deleteInfinityDesktopWithUndo } from "./infinityUndo";
import { resetInfinityRememberedMessages, useInfinityRecentMessages } from "./useInfinityThreads";

const fixture = vi.hoisted(() => ({
  navigate: vi.fn(),
  newThread: vi.fn(),
  /** The desktop app's context menu: what it was shown and the row it answers. */
  contextMenu: null as null | { show: (items: unknown) => Promise<string | null> },
  /** The thread the stand-in chat's "Open linked thread" link points to. */
  linkTarget: null as null | string,
  /** Called with the thread of every stand-in chat that renders. */
  chatRender: vi.fn<(threadId: string) => void>(),
}));
// Spied, real otherwise: an empty desktop's new chat needs a home chat project.
vi.mock("~/lib/chatProjects", { spy: true });

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => fixture.navigate,
  // The toasts read the route; the canvas renders outside a router here.
  useParams: () => null,
}));
vi.mock("~/hooks/useDiffRouteSearch", () => ({ useDiffRouteSearch: () => ({}) }));
vi.mock("~/nativeApi", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/nativeApi")>();
  return {
    ...original,
    readNativeApi: () =>
      fixture.contextMenu ? { contextMenu: fixture.contextMenu } : original.readNativeApi(),
  };
});
vi.mock("~/hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({ handleNewThread: fixture.newThread }),
}));
// The dock's terminal tab is under test, not the terminal itself.
vi.mock("../chat/DockTerminalPane", () => ({ default: () => null }));
vi.mock("../chat/EmptyChatBackdrop", () => ({
  EmptyChatBackdrop: () => <div data-testid="backdrop" className="absolute inset-0" />,
}));
// The chat itself: a header carrying the pane chrome, a tall scrolling transcript and a
// composer field.
vi.mock("../chat/ChatThreadSurfacePrimitives", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../chat/ChatThreadSurfacePrimitives")>()),
  DeferredChatView: (props: ComponentProps<typeof DeferredChatView>) => {
    fixture.chatRender(props.threadId);
    return (
      <div
        data-testid={`chat-${props.threadId}`}
        data-composer-focus={props.composerFocus ?? "auto"}
        data-side-panel-open={String(props.rightDockOpen ?? false)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <header
          className="flex h-10 shrink-0 items-center gap-2 px-3"
          data-empty-title={props.paneChrome?.emptyTitle}
          data-collapse-actions={props.paneChrome?.collapseActions ? "" : undefined}
        >
          {props.paneChrome?.leading}
          <span className="min-w-10 flex-1 truncate">{props.threadId}</span>
          {props.paneChrome?.titleTrailing}
          {fixture.linkTarget && props.onOpenLinkedThread ? (
            <button
              type="button"
              onClick={() => props.onOpenLinkedThread?.(fixture.linkTarget as ThreadId)}
            >
              Open linked thread
            </button>
          ) : null}
          {props.onToggleRightDock ? (
            <button type="button" data-chat-dock-toggle="" onClick={props.onToggleRightDock}>
              Side panel
            </button>
          ) : null}
          <button type="button" onClick={props.onToggleDiff}>
            Toggle diff
          </button>
          <button type="button" onClick={props.onToggleDockTerminal}>
            Toggle terminal
          </button>
          <button
            type="button"
            aria-label={props.paneChrome?.overflowAction?.label}
            onClick={props.paneChrome?.overflowAction?.onSelect}
          />
          {props.paneChrome?.trailing}
          <button type="button" onClick={props.onCloseThreadPane}>
            Close chat
          </button>
        </header>
        <div
          data-testid={`transcript-${props.threadId}`}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <div style={{ height: 4000 }} />
        </div>
        <textarea data-testid={`composer-${props.threadId}`} aria-label="Composer" />
      </div>
    );
  },
}));

import { InfinityCanvas } from "./InfinityCanvas";

const WIDTH = 1385;
const HEIGHT = 852;
const METRICS = infinityMetrics(WIDTH, HEIGHT);
const TOP_BAR_HEIGHT = 44;
const isMac = navigator.platform.toLowerCase().includes("mac");
const KEYBINDINGS: ResolvedKeybindingsConfig = [
  {
    command: "chat.attention.next",
    shortcut: {
      key: "a",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: true,
      modKey: true,
    },
  },
  {
    command: "space.next",
    shortcut: {
      key: "arrowright",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: true,
      modKey: true,
    },
  },
  {
    command: "space.previous",
    shortcut: {
      key: "arrowleft",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: true,
      modKey: true,
    },
  },
];

const threadId = (id: string) => ThreadIdSchema.makeUnsafe(id);
const THREADS = ["c1", "c2", "c3", "c4", "c5", "c6", "c7"].map(threadId);

function seedThreads(ids: readonly ThreadId[]) {
  useStore.setState({
    threadShellById: Object.fromEntries(
      ids.map((id) => [
        id,
        {
          id,
          title: `Chat ${id}`,
          projectId: "project-1",
          modelSelection: { provider: "codex", model: "gpt-5" },
        },
      ]),
    ) as never,
  });
}

/**
 * One desktop with `count` panes in a row (cells 0…count-1), the first focused, its camera at
 * `camera` (the first pane centred at 100% by default).
 */
function seedDesktop(count: number, camera?: InfinityCamera) {
  const store = useInfinityStore.getState();
  for (const id of THREADS.slice(0, count)) store.addThreadPane(id);
  const desktop = activeInfinityDesktop(useInfinityStore.getState());
  store.setFocusedPane(desktop.id, desktop.panes[0]!.id);
  store.setDesktopCamera(
    desktop.id,
    camera ?? centreInfinityCamera({ col: 0, row: 0 }, 1, METRICS),
  );
  return desktop.id;
}

const activeDesktop = () => activeInfinityDesktop(useInfinityStore.getState());
const activeCamera = () => activeDesktop().camera!;
const focusedPane = () =>
  activeDesktop().panes.find((pane) => pane.id === activeDesktop().focusedPaneId);
const focusRequests = (id: ThreadId) =>
  useComposerFocusRequestStore.getState().requestsByThreadId[id] ?? 0;
const focusCancels = () => useComposerFocusRequestStore.getState().cancelGeneration;

async function mount(options: { width?: number } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  client.setQueryData(serverConfigQueryOptions().queryKey, {
    keybindings: KEYBINDINGS,
  } as never);
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <div
          data-testid="canvas-frame"
          style={{
            position: "relative",
            display: "flex",
            flexDirection: "column",
            width: options.width ?? WIDTH,
            // The canvas keeps the reference height below the top bar.
            height: HEIGHT + TOP_BAR_HEIGHT,
          }}
        >
          <InfinityCanvas
            header={({ center }) => (
              // The route's top bar: its own row above the canvas, a size container.
              <div
                data-testid="route-header"
                className="@container flex w-full items-center gap-2"
                style={{ height: TOP_BAR_HEIGHT }}
              >
                Desktop status
                {center}
              </div>
            )}
          />
        </div>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** The canvas renders once it has measured its size. */
async function panesShown(count: number) {
  await expect.poll(() => document.querySelectorAll("[data-infinity-pane]").length).toBe(count);
}

function viewport(): HTMLElement {
  return document.querySelector<HTMLElement>("[data-infinity-viewport]")!;
}

function world(): HTMLElement {
  return document.querySelector<HTMLElement>("[data-infinity-world]")!;
}

function paneElement(index: number): HTMLElement {
  return document.querySelector<HTMLElement>(
    `[data-infinity-pane="${activeDesktop().panes[index]!.id}"]`,
  )!;
}

function wheel(target: Element, init: WheelEventInit) {
  const rect = viewport().getBoundingClientRect();
  const event = new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    clientX: rect.left + 600,
    clientY: rect.top + 300,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

function key(target: Element, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

/** A mouse pointer event (pointer 1 is the mouse, so it can be captured). */
function pointer(target: EventTarget, type: string, init: PointerEventInit) {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: "mouse",
      ...init,
    }),
  );
}

const preventDefault = (event: Event) => event.preventDefault();

/** The inspector: the right dock beside the canvas. */
function inspector() {
  const content = document.querySelector<HTMLElement>("[data-right-dock-content]");
  const sidebar = content?.closest<HTMLElement>('[data-slot="sidebar"]') ?? null;
  return {
    content,
    open: sidebar?.dataset.state === "expanded",
    tabs: content
      ? Array.from(content.querySelectorAll<HTMLElement>("[data-surface-tab]"), (tab) =>
          tab.textContent?.trim(),
        )
      : [],
  };
}

const threadDock = (id: ThreadId) => selectRightDockState(id)(useRightDockStore.getState());
const inspectorOpen = () => activeDesktop().inspectorOpen ?? false;

const settle = () => new Promise((resolve) => setTimeout(resolve, 250));

beforeEach(() => {
  // Animations jump straight to their end, so camera commands settle synchronously.
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        onchange: null,
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
  useInfinityStore.setState(useInfinityStore.getInitialState(), true);
  useComposerFocusRequestStore.setState(useComposerFocusRequestStore.getInitialState(), true);
  useComposerActionRequestStore.setState(useComposerActionRequestStore.getInitialState(), true);
  useRightDockStore.setState(useRightDockStore.getInitialState(), true);
  resetInfinityRememberedMessages();
  fixture.navigate.mockReset();
  fixture.newThread.mockReset();
  fixture.chatRender.mockReset();
  fixture.contextMenu = null;
  fixture.linkTarget = null;
  seedThreads(THREADS);
});

afterEach(() => {
  vi.restoreAllMocks();
  useInfinityStore.setState(useInfinityStore.getInitialState(), true);
  useComposerFocusRequestStore.setState(useComposerFocusRequestStore.getInitialState(), true);
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  useComposerActionRequestStore.setState(useComposerActionRequestStore.getInitialState(), true);
  useRightDockStore.setState(useRightDockStore.getInitialState(), true);
  useStore.setState(useStore.getInitialState(), true);
  resetInfinityRememberedMessages();
  localStorage.clear();
});

describe("InfinityCanvas", () => {
  it("zooms as one uniform scale: a pane keeps its layout and only gets smaller or larger", async () => {
    seedDesktop(3);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[0]}`)).toBeInTheDocument();
      const chat = await page.getByTestId(`chat-${THREADS[0]}`).element();
      const layoutWidth = (chat as HTMLElement).offsetWidth;
      const zoomOut = page.getByRole("button", { name: "Zoom out" });
      const zoomIn = page.getByRole("button", { name: "Zoom in" });
      for (const expected of [0.75, 0.5, 0.25, 0.1]) {
        await zoomOut.click();
        await expect.poll(() => activeCamera().zoom).toBe(expected);
        const box = paneElement(0).getBoundingClientRect();
        expect(box.width).toBeCloseTo(INFINITY_CELL_WIDTH * expected, 0);
        expect(box.height).toBeCloseTo(INFINITY_CELL_HEIGHT * expected, 0);
        // The chat inside is laid out at its 100% width: it never reflows or stretches.
        expect((chat as HTMLElement).offsetWidth).toBe(layoutWidth);
      }
      await expect.element(zoomOut).toBeDisabled();
      for (const expected of [0.25, 0.5, 0.75, 1, 1.5, 2]) {
        await zoomIn.click();
        await expect.poll(() => activeCamera().zoom).toBe(expected);
      }
      await expect.element(zoomIn).toBeDisabled();
      expect(world().style.transform).toMatch(new RegExp(`scale\\(${INFINITY_MAX_ZOOM}\\)$`));
      // A pinch past the limits is clamped too.
      wheel(viewport(), { ctrlKey: true, deltaY: 4000 });
      await expect.poll(() => activeCamera().zoom).toBe(INFINITY_MIN_ZOOM);
    } finally {
      await screen.unmount();
    }
  });

  it("promotes the world layer only while the camera moves", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      expect(world().style.willChange).toBe("");
      wheel(viewport(), { deltaX: 30, deltaY: 20 });
      expect(world().style.willChange).toBe("transform");
      await settle();
      await expect.poll(() => world().style.willChange).toBe("");
    } finally {
      await screen.unmount();
    }
  });

  it("scrolls any live chat under the wheel, focused or not; sideways it pans, pinch zooms", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      await expect.element(page.getByTestId(`chat-${THREADS[1]}`)).toBeInTheDocument();
      const before = activeCamera();
      const focused = await page.getByTestId(`transcript-${THREADS[0]}`).element();
      expect(wheel(focused, { deltaY: 120 }).defaultPrevented).toBe(false);
      await settle();
      // The other live chat scrolls too, without taking the focus.
      const other = await page.getByTestId(`transcript-${THREADS[1]}`).element();
      expect(wheel(other, { deltaY: 120 }).defaultPrevented).toBe(false);
      await settle();
      expect(activeCamera()).toEqual(before);
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
      // A clearly sideways gesture over it pans the canvas.
      expect(wheel(other, { deltaX: 40, deltaY: 10 }).defaultPrevented).toBe(true);
      await expect.poll(() => activeCamera().x).toBeCloseTo(before.x - 40, 6);
      expect(activeCamera().y).toBeCloseTo(before.y - 10, 6);
      // A pinch over the focused chat zooms the canvas.
      expect(wheel(focused, { ctrlKey: true, deltaY: 40 }).defaultPrevented).toBe(true);
      await expect.poll(() => activeCamera().zoom).toBeLessThan(before.zoom);
      // The backdrop stays put while the canvas moves.
      const backdrop = (await page.getByTestId("backdrop").element()).getBoundingClientRect();
      expect(backdrop.left).toBe(viewport().getBoundingClientRect().left);
    } finally {
      await screen.unmount();
    }
  });

  it("starts a fresh scroll gesture after pinching in free mode", async () => {
    seedDesktop(1);
    const screen = await mount();
    try {
      await panesShown(1);
      const chat = page.getByTestId(`transcript-${THREADS[0]}`).element();
      expect(wheel(chat, { deltaX: 44 }).defaultPrevented).toBe(true);
      expect(wheel(chat, { ctrlKey: true, deltaY: -4 }).defaultPrevented).toBe(true);
      expect(wheel(chat, { deltaY: 36 }).defaultPrevented).toBe(false);
      expect(wheel(chat, { ctrlKey: true, deltaY: 4 }).defaultPrevented).toBe(true);
      expect(wheel(chat, { deltaX: 44 }).defaultPrevented).toBe(true);
    } finally {
      await screen.unmount();
    }
  });

  it("pans over a chat that is not focused in an overview zoom; the focused one still scrolls", async () => {
    seedDesktop(2, { x: 8, y: 8, zoom: 0.5 });
    const screen = await mount();
    try {
      await panesShown(2);
      await expect.element(page.getByTestId(`chat-${THREADS[1]}`)).toBeInTheDocument();
      const before = activeCamera();
      const focused = await page.getByTestId(`transcript-${THREADS[0]}`).element();
      expect(wheel(focused, { deltaY: 30 }).defaultPrevented).toBe(false);
      await settle();
      const other = await page.getByTestId(`transcript-${THREADS[1]}`).element();
      expect(wheel(other, { deltaY: 30 }).defaultPrevented).toBe(true);
      await expect.poll(() => activeCamera().y).toBeCloseTo(before.y - 30, 6);
    } finally {
      await screen.unmount();
    }
  });

  it("pans with Space + drag over a pane and with the middle button", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      const before = activeCamera();
      key(document.body, { key: " ", code: "Space" });
      await expect.poll(() => document.querySelector("[data-infinity-pan-overlay]")).not.toBeNull();
      const overlay = document.querySelector("[data-infinity-pan-overlay]")!;
      const start = paneElement(0).getBoundingClientRect();
      const x = start.left + 100;
      const y = start.top + 200;
      pointer(overlay, "pointerdown", { button: 0, buttons: 1, clientX: x, clientY: y });
      pointer(window, "pointermove", { buttons: 1, clientX: x + 120, clientY: y + 60 });
      pointer(window, "pointerup", { button: 0, clientX: x + 120, clientY: y + 60 });
      await expect.poll(() => activeCamera().x).toBeCloseTo(before.x + 120, 6);
      expect(activeCamera().y).toBeCloseTo(before.y + 60, 6);
      window.dispatchEvent(new KeyboardEvent("keyup", { key: " " }));
      await expect.poll(() => document.querySelector("[data-infinity-pan-overlay]")).toBeNull();
      // The middle button pans from over a chat, without Space.
      const transcript = await page.getByTestId(`transcript-${THREADS[0]}`).element();
      const moved = activeCamera();
      pointer(transcript, "pointerdown", { button: 1, buttons: 4, clientX: x, clientY: y });
      pointer(window, "pointermove", { buttons: 4, clientX: x - 50, clientY: y - 30 });
      pointer(window, "pointerup", { button: 1, clientX: x - 50, clientY: y - 30 });
      await expect.poll(() => activeCamera().x).toBeCloseTo(moved.x - 50, 6);
      expect(activeCamera().y).toBeCloseTo(moved.y - 30, 6);
    } finally {
      await screen.unmount();
    }
  });

  it("selects a clicked pane without moving the camera or the caret", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[1]}`)).toBeInTheDocument();
      // Panes ask their chat to take the caret only on request.
      expect(
        (await page.getByTestId(`chat-${THREADS[1]}`).element()).getAttribute(
          "data-composer-focus",
        ),
      ).toBe("on-request");
      const before = activeCamera();
      const transcript = await page.getByTestId(`transcript-${THREADS[1]}`).element();
      pointer(transcript, "pointerdown", { button: 0, buttons: 1 });
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
      expect(activeCamera()).toEqual(before);
      expect(focusRequests(THREADS[1]!)).toBe(0);
      // Enter on the canvas puts the caret in the focused pane's composer.
      expect(key(document.body, { key: "Enter", code: "Enter" }).defaultPrevented).toBe(true);
      await expect.poll(() => focusRequests(THREADS[1]!)).toBe(1);
    } finally {
      await screen.unmount();
    }
  });

  it("moves between panes with the arrows, N, ⇧N and digits, centring each one", async () => {
    seedDesktop(4);
    const screen = await mount();
    try {
      await panesShown(4);
      const panes = activeDesktop().panes;
      const expectFocusedAndCentred = async (index: number) => {
        await expect.poll(() => focusedPane()?.id).toBe(panes[index]!.id);
        expect(activeCamera()).toEqual(centreInfinityCamera(panes[index]!, 1, METRICS));
      };
      expect(key(document.body, { key: "ArrowRight", code: "ArrowRight" }).defaultPrevented).toBe(
        true,
      );
      await expectFocusedAndCentred(1);
      key(document.body, { key: "n", code: "KeyN" });
      await expectFocusedAndCentred(2);
      key(document.body, { key: "N", code: "KeyN", shiftKey: true });
      await expectFocusedAndCentred(1);
      key(document.body, { key: "4", code: "Digit4" });
      await expectFocusedAndCentred(3);
      // C centres the focused pane again after a pan, at the same zoom.
      wheel(viewport(), { deltaX: 200 });
      await settle();
      key(document.body, { key: "c", code: "KeyC" });
      await expectFocusedAndCentred(3);
    } finally {
      await screen.unmount();
    }
  });

  it("fits all, zooms to the pane, returns to 100% and steps ⌘+/⌘− on the canvas", async () => {
    seedDesktop(4);
    const screen = await mount();
    try {
      await panesShown(4);
      const panes = activeDesktop().panes;
      key(document.body, { key: "!", code: "Digit1", shiftKey: true });
      await expect.poll(() => activeCamera()).toEqual(fitAllInfinityCamera(panes, METRICS));
      key(document.body, { key: "@", code: "Digit2", shiftKey: true });
      await expect.poll(() => activeCamera()).toEqual(zoomToInfinityPaneCamera(panes[0]!, METRICS));
      key(document.body, { key: "!", code: "Digit1", shiftKey: true });
      key(document.body, { key: ")", code: "Digit0", shiftKey: true });
      await expect.poll(() => activeCamera().zoom).toBe(1);
      // ⌘= / ⌘− are the canvas's here, so the app-wide zoom never fires.
      const zoomIn = key(document.body, {
        key: "=",
        code: "Equal",
        metaKey: isMac,
        ctrlKey: !isMac,
      });
      expect(zoomIn.defaultPrevented).toBe(true);
      await expect.poll(() => activeCamera().zoom).toBe(1.5);
      key(document.body, { key: "-", code: "Minus", metaKey: isMac, ctrlKey: !isMac });
      await expect.poll(() => activeCamera().zoom).toBe(1);
    } finally {
      await screen.unmount();
    }
  });

  it("leaves keys to a composer that has the caret, and Esc returns to the canvas", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      const composer = (await page
        .getByTestId(`composer-${THREADS[0]}`)
        .element()) as HTMLTextAreaElement;
      composer.focus();
      const before = activeCamera();
      for (const init of [
        { key: "ArrowRight", code: "ArrowRight" },
        { key: "n", code: "KeyN" },
        { key: " ", code: "Space" },
        { key: "f", code: "KeyF" },
      ]) {
        expect(key(composer, init).defaultPrevented).toBe(false);
      }
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
      expect(activeCamera()).toEqual(before);
      expect(document.querySelector("[data-infinity-pan-overlay]")).toBeNull();
      // An Esc someone else used (a suggestion list closing) keeps the caret.
      composer.addEventListener("keydown", preventDefault, { once: true });
      key(composer, { key: "Escape", code: "Escape" });
      await settle();
      expect(document.activeElement).toBe(composer);
      // A free Esc leaves typing mode: the canvas has the keyboard again.
      key(composer, { key: "Escape", code: "Escape" });
      await expect.poll(() => document.activeElement).toBe(viewport());
      key(viewport(), { key: "ArrowRight", code: "ArrowRight" });
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
    } finally {
      await screen.unmount();
    }
  });

  it("goes full screen on the same chat element and comes back to the same camera", async () => {
    seedDesktop(3);
    const screen = await mount();
    try {
      await panesShown(3);
      await expect.element(page.getByTestId(`chat-${THREADS[1]}`)).toBeInTheDocument();
      const chat = await page.getByTestId(`chat-${THREADS[1]}`).element();
      const before = activeCamera();
      paneElement(1).querySelector<HTMLButtonElement>('button[aria-label="Full screen"]')!.click();
      await expect.poll(() => paneElement(1).getBoundingClientRect().width).toBeCloseTo(WIDTH, 0);
      const box = paneElement(1).getBoundingClientRect();
      const view = viewport().getBoundingClientRect();
      expect(box.left).toBeCloseTo(view.left, 0);
      expect(box.top).toBeCloseTo(view.top, 0);
      expect(box.height).toBeCloseTo(HEIGHT, 0);
      // The chat reflows to the full width, and it is the same element: never mounted twice.
      expect((chat as HTMLElement).offsetWidth).toBeGreaterThan(INFINITY_CELL_WIDTH * 2);
      expect(await page.getByTestId(`chat-${THREADS[1]}`).element()).toBe(chat);
      expect(document.querySelectorAll(`[data-testid="chat-${THREADS[1]}"]`)).toHaveLength(1);
      expect(activeCamera()).toEqual(before);
      expect(focusedPane()?.threadId).toBe(THREADS[1]);
      // The dock steps out of the way.
      expect(document.querySelector("[data-infinity-dock]")?.getAttribute("aria-hidden")).toBe(
        "true",
      );
      key(document.body, { key: "Escape", code: "Escape" });
      await expect
        .poll(() => paneElement(1).getBoundingClientRect().width)
        .toBeCloseTo(INFINITY_CELL_WIDTH, 0);
      expect(activeCamera()).toEqual(before);
      expect(await page.getByTestId(`chat-${THREADS[1]}`).element()).toBe(chat);
      // F toggles it from the keyboard too.
      key(document.body, { key: "f", code: "KeyF" });
      await expect.poll(() => paneElement(1).getBoundingClientRect().width).toBeCloseTo(WIDTH, 0);
      key(document.body, { key: "f", code: "KeyF" });
      await expect
        .poll(() => paneElement(1).getBoundingClientRect().width)
        .toBeCloseTo(INFINITY_CELL_WIDTH, 0);
    } finally {
      await screen.unmount();
    }
  });

  it("opens a new pane right of the focused one, centred, with the caret in its composer", async () => {
    const store = useInfinityStore.getState();
    store.addThreadPane(THREADS[0]!);
    store.addThreadPane(THREADS[1]!);
    store.addThreadPane(THREADS[2]!);
    const desktop = activeDesktop();
    // The third pane starts a second row, so its neighbor belongs on that row.
    store.movePane(desktop.id, desktop.panes[2]!.id, { col: 0, row: 1 });
    store.setFocusedPane(desktop.id, desktop.panes[2]!.id);
    store.setDesktopCamera(desktop.id, { x: 0, y: 0, zoom: 0.25 });
    fixture.newThread.mockResolvedValue(THREADS[4]);
    const screen = await mount();
    try {
      await panesShown(3);
      await page.getByRole("button", { name: "New thread" }).click();
      await expect.poll(() => activeDesktop().panes.length).toBe(4);
      const added = activeDesktop().panes.at(-1)!;
      expect(added).toMatchObject({ threadId: THREADS[4], col: 1, row: 1 });
      expect(activeDesktop().focusedPaneId).toBe(added.id);
      // Zoomed out under 50%: the new pane comes in at 100%, centred.
      await expect.poll(() => activeCamera()).toEqual(centreInfinityCamera(added, 1, METRICS));
      await expect.poll(() => focusRequests(THREADS[4]!)).toBe(1);
    } finally {
      await screen.unmount();
    }
  });

  it("shows static copies beyond the live budget and makes a clicked one live in place", async () => {
    seedDesktop(6, { x: 8, y: 8, zoom: 0.5 });
    const screen = await mount();
    try {
      await panesShown(6);
      await expect.poll(() => document.querySelectorAll('[data-testid^="chat-"]').length).toBe(4);
      expect(document.querySelectorAll("[data-infinity-static-pane]")).toHaveLength(2);
      const staticPane = paneElement(5);
      expect(staticPane.querySelector("[data-infinity-static-pane]")).not.toBeNull();
      expect(staticPane.textContent).toContain(`Chat ${THREADS[5]}`);
      const before = activeCamera();
      pointer(staticPane.querySelector("[data-infinity-static-pane]")!, "pointerdown", {
        button: 0,
        buttons: 1,
      });
      await expect.element(page.getByTestId(`chat-${THREADS[5]}`)).toBeInTheDocument();
      expect(focusedPane()?.threadId).toBe(THREADS[5]);
      expect(activeCamera()).toEqual(before);
      expect(document.querySelectorAll('[data-testid^="chat-"]')).toHaveLength(4);
    } finally {
      await screen.unmount();
    }
  });

  it("names panes with constant-size title chips once their headers get too small", async () => {
    const desktopId = seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      const layer = document.querySelector<HTMLElement>("[data-infinity-title-layer]")!;
      expect(layer.dataset.titles).toBe("off");
      useInfinityStore
        .getState()
        .setDesktopCamera(desktopId, centreInfinityCamera({ col: 0, row: 0 }, 0.25, METRICS));
      await expect.poll(() => layer.dataset.titles).toBe("on");
      const chip = layer.querySelector<HTMLElement>(
        `[data-infinity-title-chip="${activeDesktop().panes[1]!.id}"]`,
      )!;
      expect(chip.textContent).toContain(`Chat ${THREADS[1]}`);
      const label = chip.querySelector<HTMLElement>(".truncate")!;
      expect(label.clientWidth).toBeGreaterThan(0);
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
      // Anchored at the pane's top-left, inside the pane, no wider than the pane on screen.
      const pane = paneElement(1).getBoundingClientRect();
      const box = chip.getBoundingClientRect();
      expect(box.left).toBeCloseTo(pane.left, 0);
      expect(box.top).toBeCloseTo(pane.top, 0);
      expect(box.width).toBeLessThanOrEqual(pane.width + 0.5);
    } finally {
      await screen.unmount();
    }
  });

  it("shows the minimap from five panes and moves the camera where it is clicked", async () => {
    seedDesktop(5);
    const screen = await mount();
    try {
      await panesShown(4);
      // At 100% the map stays out of the way (it would cover a composer); zoomed out it shows.
      expect(page.getByRole("group", { name: "Desktop map" }).query()).toBeNull();
      useInfinityStore
        .getState()
        .setDesktopCamera(activeDesktop().id, { ...activeCamera(), zoom: 0.5 });
      await expect
        .poll(() => page.getByRole("group", { name: "Desktop map" }).query())
        .not.toBeNull();
      const map = await page.getByRole("group", { name: "Desktop map" }).element();
      const rect = map.getBoundingClientRect();
      const before = activeCamera();
      pointer(map, "pointerdown", {
        button: 0,
        buttons: 1,
        clientX: rect.right - 6,
        clientY: rect.top + rect.height / 2,
      });
      await expect.poll(() => activeCamera().x).toBeLessThan(before.x);
      expect(activeCamera().zoom).toBe(before.zoom);
      // Neighbouring panes stay apart, and the focused one is a brighter fill, not an outline
      // like the view rect.
      const rects = activeDesktop().panes.map((entry) =>
        map.querySelector(`[data-infinity-minimap-pane="${entry.id}"]`)!.getBoundingClientRect(),
      );
      for (let index = 0; index + 1 < rects.length; index += 1) {
        expect(rects[index + 1]!.left - rects[index]!.right).toBeGreaterThanOrEqual(1);
      }
      const focusedRect = map.querySelector<HTMLElement>(
        "[data-infinity-minimap-pane][data-focused]",
      )!;
      const otherRect = map.querySelector<HTMLElement>(
        "[data-infinity-minimap-pane]:not([data-focused])",
      )!;
      expect(getComputedStyle(focusedRect).boxShadow).toBe("none");
      expect(getComputedStyle(focusedRect).borderTopWidth).toBe("0px");
      expect(getComputedStyle(focusedRect).outlineStyle).toBe("none");
      expect(getComputedStyle(focusedRect).backgroundColor).not.toBe(
        getComputedStyle(otherRect).backgroundColor,
      );
      // Wider panes make the same row longer, so the map that fits it gets flatter.
      useInfinityStore.getState().setPaneWidth(INFINITY_CELL_WIDTH + 200);
      await expect.poll(() => map.getBoundingClientRect().height).toBeLessThan(rect.height - 1);
      useInfinityStore.getState().setPaneWidth(INFINITY_CELL_WIDTH);
      // Fewer panes: no minimap.
      useInfinityStore.getState().removePane(activeDesktop().id, activeDesktop().panes[4]!.id);
      await expect.poll(() => page.getByRole("group", { name: "Desktop map" }).query()).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it("keeps canvas keys and Esc working while a toast with actions shows", async () => {
    seedDesktop(4);
    const screen = await mount();
    const toastId = toastManager.add({
      type: "info",
      title: "Pi update available",
      timeout: 0,
      actionProps: { children: "Update" },
    });
    try {
      await panesShown(4);
      // The toast is a dialog to the generic overlay check: the case this guards.
      await expect.poll(() => hasOpenDismissibleOverlay()).toBe(true);
      expect(
        key(document.body, { key: "!", code: "Digit1", shiftKey: true }).defaultPrevented,
      ).toBe(true);
      await expect
        .poll(() => activeCamera())
        .toEqual(fitAllInfinityCamera(activeDesktop().panes, METRICS));
      const composer = (await page
        .getByTestId(`composer-${THREADS[0]}`)
        .element()) as HTMLTextAreaElement;
      composer.focus();
      key(composer, { key: "Escape", code: "Escape" });
      await expect.poll(() => document.activeElement).toBe(viewport());
    } finally {
      toastManager.close(toastId);
      await screen.unmount();
    }
  });

  it("leaves typing on Esc or a canvas key even after the composer lost the caret", async () => {
    seedDesktop(3);
    const screen = await mount();
    try {
      await panesShown(3);
      await expect.element(page.getByTestId(`chat-${THREADS[0]}`)).toBeInTheDocument();
      // Enter asks for the caret and calls nothing off.
      key(document.body, { key: "Enter", code: "Enter" });
      await expect.poll(() => focusRequests(THREADS[0]!)).toBe(1);
      expect(focusCancels()).toBe(0);
      // A new chat's first send remounts its composer: the caret falls to the page. Esc
      // there still leaves typing: an owed focus is called off and the canvas has the keys.
      (document.activeElement as HTMLElement | null)?.blur();
      expect(document.activeElement).toBe(document.body);
      key(document.body, { key: "Escape", code: "Escape" });
      await expect.poll(() => focusCancels()).toBe(1);
      expect(document.activeElement).toBe(viewport());
      // So does any canvas key that moves on, such as picking another pane.
      key(viewport(), { key: "2", code: "Digit2" });
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
      expect(focusCancels()).toBe(2);
      // And a press on the empty canvas.
      pointer(viewport(), "pointerdown", { button: 0, buttons: 1 });
      expect(focusCancels()).toBe(3);
    } finally {
      await screen.unmount();
    }
  });

  it("only keeps short plain-text previews when the live transcript is evicted", async () => {
    const id = THREADS[0]!;
    const body = "x".repeat(100_000);
    useStore.setState({
      messageIdsByThreadId: { [id]: ["reply"] },
      messageByThreadId: {
        [id]: { reply: { id: "reply", role: "assistant", text: "**Hi** " + body } },
      },
    } as never);
    function Preview() {
      const messages = useInfinityRecentMessages(id);
      const hasTranscript = useStore((state) => Boolean(state.messageByThreadId?.[id]));
      return (
        <p data-testid="cached-preview" data-loaded={hasTranscript}>
          {messages[0]?.text}
        </p>
      );
    }
    const screen = await render(<Preview />);
    try {
      const preview = page.getByTestId("cached-preview");
      const expected = "Hi " + body.slice(0, 597);
      await expect.element(preview).toHaveAttribute("data-loaded", "true");
      expect(preview.element().textContent).toBe(expected);
      useStore.setState({ messageIdsByThreadId: {}, messageByThreadId: {} });
      await expect.element(preview).toHaveAttribute("data-loaded", "false");
      expect(preview.element().textContent).toBe(expected);
    } finally {
      await screen.unmount();
    }
  });

  it("keeps the preview of a chat that loaded after its static copy mounted", async () => {
    const id = THREADS[0]!;
    useStore.setState({ messageIdsByThreadId: {}, messageByThreadId: {} });
    function Preview() {
      return <p data-testid="late-preview">{useInfinityRecentMessages(id)[0]?.text ?? "none"}</p>;
    }
    const screen = await render(<Preview />);
    try {
      const preview = page.getByTestId("late-preview");
      const unloaded = preview.element().textContent;
      expect(unloaded).not.toBe("Late reply");
      useStore.setState({
        messageIdsByThreadId: { [id]: ["reply"] },
        messageByThreadId: {
          [id]: { reply: { id: "reply", role: "assistant", text: "Late reply" } },
        },
      } as never);
      await expect.element(preview).toHaveTextContent("Late reply");
      useStore.setState({ messageIdsByThreadId: {}, messageByThreadId: {} });
      await settle();
      expect(preview.element().textContent).toBe("Late reply");
    } finally {
      await screen.unmount();
    }
  });

  it("shows an empty draft's static copy as the empty landing with its composer", async () => {
    const draftId = THREADS[4]!;
    seedDesktop(6, { x: 8, y: 8, zoom: 0.5 });
    // The fifth pane is an unsent draft in a project; it and the sixth are beyond the budget.
    const shells = { ...useStore.getState().threadShellById };
    delete shells[draftId];
    useStore.setState({
      threadShellById: shells,
      projects: [
        {
          id: "project-2",
          kind: "project",
          name: "synara",
          cwd: "/repo/synara",
          folderName: "synara",
        },
      ],
    } as never);
    useComposerDraftStore.setState({
      draftThreadsByThreadId: { [draftId]: { projectId: "project-2" } },
    } as never);
    const screen = await mount();
    try {
      await panesShown(6);
      const draft = paneElement(4);
      await expect.poll(() => draft.querySelector("[data-infinity-static-pane]")).not.toBeNull();
      const heading = draft.querySelector('[data-testid="empty-landing-heading"]');
      expect(heading?.textContent).toBe("What should we do in synara?");
      const composer = draft.querySelector<HTMLElement>("[data-composer-tray]")!;
      expect(composer.textContent).toContain("synara");
      expect(composer.textContent).toContain("Do anything in Synara");
      // A chat with messages keeps its transcript look and the idle composer's placeholder.
      const other = paneElement(5);
      expect(other.querySelector("[data-infinity-static-pane]")).not.toBeNull();
      expect(other.querySelector('[data-testid="empty-landing-heading"]')).toBeNull();
      expect(other.querySelector("[data-composer-tray]")?.textContent).toContain(
        "Do anything in Synara",
      );
    } finally {
      await screen.unmount();
    }
  });

  it("shows the focused pane's own dock in the inspector and follows the selection", async () => {
    const desktopId = seedDesktop(3);
    useRightDockStore.getState().openPane(THREADS[0]!, { kind: "subagents" });
    useRightDockStore.getState().openPane(THREADS[1]!, { kind: "backgroundTasks" });
    useRightDockStore.getState().setDockOpen(THREADS[0]!, false);
    useRightDockStore.getState().setDockOpen(THREADS[1]!, false);
    const screen = await mount();
    try {
      await panesShown(3);
      expect(inspector().open).toBe(false);
      useInfinityStore.getState().setInspectorOpen(desktopId, true);
      await expect.poll(() => inspector().open).toBe(true);
      expect(inspector().tabs).toEqual(["Subagents"]);
      // Selection moves: the inspector stays open on the next pane's own tabs.
      key(document.body, { key: "ArrowRight", code: "ArrowRight" });
      await expect.poll(() => inspector().tabs).toEqual(["Background tasks"]);
      expect(inspector().open).toBe(true);
      expect(inspectorOpen()).toBe(true);
      // A thread with no tabs yet shows the dock's own empty state (its launcher).
      key(document.body, { key: "ArrowRight", code: "ArrowRight" });
      await expect.poll(() => inspector().tabs).toEqual([]);
      expect(inspector().content?.querySelector("nav")).not.toBeNull();
      // Closing it from the dock closes the desktop's inspector.
      const collapse = inspector().content!.querySelector<HTMLButtonElement>(
        'button[aria-label="Collapse panel"]',
      );
      collapse?.click();
      await expect.poll(() => inspectorOpen()).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("keeps the inspector open when pressing another pane's sidebar button", async () => {
    const width = window.innerWidth,
      height = window.innerHeight;
    await page.viewport(1600, 960);
    const id = seedDesktop(2, { x: 10, y: 15, zoom: 0.75 });
    useInfinityStore.getState().setInspectorOpen(id, true);
    const screen = await mount();
    try {
      await panesShown(2);
      await page
        .getByTestId(`chat-${THREADS[1]}`)
        .getByRole("button", { name: "Side panel" })
        .click();
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
      await settle();
      expect(inspectorOpen()).toBe(true);
    } finally {
      await screen.unmount();
      await page.viewport(width, height);
    }
  });

  it("reveals external dock requests even if the regular dock was open", async () => {
    const id = seedDesktop(1);
    const thread = THREADS[0]!;
    const dock = useRightDockStore.getState();
    dock.openPane(thread, { kind: "subagents" });
    const screen = await mount();
    try {
      await panesShown(1);
      expect(inspectorOpen()).toBe(false);
      for (const kind of ["sidechat", "subagents", "subagents"] as const) {
        dock.openPane(thread, { kind });
        await expect.poll(inspectorOpen).toBe(true);
        useInfinityStore.getState().setInspectorOpen(id, false);
        await expect.poll(() => inspector().open).toBe(false);
        expect(threadDock(thread).open).toBe(true);
      }
    } finally {
      await screen.unmount();
    }
  });

  it("leaves Escape in the main composer to the canvas when a sidechat is open", async () => {
    const id = seedDesktop(1);
    useRightDockStore.getState().openPane(THREADS[0]!, { kind: "sidechat" });
    useInfinityStore.getState().setInspectorOpen(id, true);
    const screen = await mount();
    try {
      await expect.poll(() => inspector().open).toBe(true);
      const composer = page.getByTestId(`composer-${THREADS[0]}`);
      (composer.element() as HTMLElement).focus();
      key(composer.element(), { key: "Escape", code: "Escape" });
      await expect.poll(() => document.activeElement === viewport()).toBe(true);
      expect(inspectorOpen()).toBe(true);
      key(inspector().content!, { key: "Escape", code: "Escape" });
      await expect.poll(inspectorOpen).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("opens the inspector from a pane's header, focusing that pane in place", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[1]}`)).toBeInTheDocument();
      const before = activeCamera();
      const chat = await page.getByTestId(`chat-${THREADS[1]}`).element();
      const sidePanel = Array.from(chat.querySelectorAll("button")).find(
        (button) => button.textContent === "Side panel",
      )!;
      sidePanel.click();
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
      await expect.poll(() => inspectorOpen()).toBe(true);
      await expect.poll(() => inspector().open).toBe(true);
      // Pane 2 was in view: selecting it did not move the camera.
      expect(activeCamera().zoom).toBe(before.zoom);
      // Its own side-panel button toggles the inspector closed again.
      sidePanel.click();
      await expect.poll(() => inspectorOpen()).toBe(false);
      // A dock toggle on the focused pane (what ⌘D runs there) acts on its thread's dock.
      const toggleDiff = Array.from(chat.querySelectorAll("button")).find(
        (button) => button.textContent === "Toggle diff",
      )!;
      toggleDiff.click();
      await expect.poll(() => inspectorOpen()).toBe(true);
      expect(threadDock(THREADS[1]!).panes.map((pane) => pane.kind)).toEqual(["diff"]);
      expect(threadDock(THREADS[0]!).panes).toEqual([]);
      toggleDiff.click();
      await expect.poll(() => inspectorOpen()).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("shrinks the canvas for the inspector and keeps the focused pane in view", async () => {
    const desktopId = seedDesktop(3);
    const panes = activeDesktop().panes;
    // The third pane centred at 100%, near the right edge once the canvas narrows.
    useInfinityStore.getState().setFocusedPane(desktopId, panes[2]!.id);
    useInfinityStore
      .getState()
      .setDesktopCamera(desktopId, centreInfinityCamera(panes[2]!, 1, METRICS));
    const screen = await mount();
    try {
      await panesShown(3);
      await expect.element(page.getByTestId(`chat-${THREADS[2]}`)).toBeInTheDocument();
      const chat = (await page.getByTestId(`chat-${THREADS[2]}`).element()) as HTMLElement;
      const layoutWidth = chat.offsetWidth;
      const fullWidth = viewport().getBoundingClientRect().width;
      const before = activeCamera();
      // A width resized earlier (the dock's own persistence): wide enough to cover the pane.
      localStorage.setItem(INFINITY_INSPECTOR_WIDTH_STORAGE_KEY, "700");
      useInfinityStore.getState().setInspectorOpen(desktopId, true);
      // The canvas narrows to what the inspector leaves; once it settles, the camera moves
      // (zoom kept) so the focused pane sits inside it.
      await expect
        .poll(() => viewport().getBoundingClientRect().width, { timeout: 3000 })
        .toBeLessThan(fullWidth - 400);
      await expect.poll(() => activeCamera().x, { timeout: 3000 }).toBeLessThan(before.x);
      const pane = paneElement(2).getBoundingClientRect();
      const canvasArea = viewport().getBoundingClientRect();
      expect(pane.right).toBeLessThanOrEqual(canvasArea.right + 0.5);
      expect(pane.left).toBeGreaterThanOrEqual(canvasArea.left - 0.5);
      expect(activeCamera().zoom).toBe(1);
      // Panes are never rescaled or reflowed.
      expect(paneElement(2).getBoundingClientRect().width).toBeCloseTo(INFINITY_CELL_WIDTH, 0);
      expect(chat.offsetWidth).toBe(layoutWidth);
      // The dock stays centred in the canvas area, left of the inspector, its field kept.
      const dock = document.querySelector<HTMLElement>("[data-infinity-dock] [role=toolbar]")!;
      const area = viewport().getBoundingClientRect();
      const dockBox = dock.getBoundingClientRect();
      expect(dockBox.left + dockBox.width / 2).toBeCloseTo(area.left + area.width / 2, 0);
      expect(dockBox.right).toBeLessThan(area.right);
      expect(
        document.querySelector("[data-infinity-dock-field]")!.getBoundingClientRect().width,
      ).toBeGreaterThan(0);
      // Full screen covers the canvas area only, beside the inspector.
      key(document.body, { key: "f", code: "KeyF" });
      await expect
        .poll(() => paneElement(2).getBoundingClientRect().width)
        .toBeCloseTo(viewport().getBoundingClientRect().width, 0);
      expect(paneElement(2).getBoundingClientRect().left).toBeCloseTo(area.left, 0);
      expect(inspector().open).toBe(true);
    } finally {
      await screen.unmount();
    }
  });

  it("leaves keys inside the inspector to it, and gives them back on a canvas press", async () => {
    const desktopId = seedDesktop(3);
    useInfinityStore.getState().setInspectorOpen(desktopId, true);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[0]}`)).toBeInTheDocument();
      await expect.poll(() => inspector().open).toBe(true);
      const launcher = inspector().content!.querySelector<HTMLButtonElement>("nav button")!;
      launcher.focus();
      for (const init of [
        { key: "ArrowRight", code: "ArrowRight" },
        { key: "n", code: "KeyN" },
        { key: "2", code: "Digit2" },
        { key: " ", code: "Space" },
        { key: "!", code: "Digit1", shiftKey: true },
      ]) {
        expect(key(launcher, init).defaultPrevented).toBe(false);
      }
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
      expect(document.querySelector("[data-infinity-pan-overlay]")).toBeNull();
      // A press in the inspector that leaves focus on the page still keeps its keys.
      launcher.blur();
      pointer(inspector().content!, "pointerdown", { button: 0, buttons: 1 });
      expect(key(document.body, { key: "2", code: "Digit2" }).defaultPrevented).toBe(false);
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
      // A press on the empty canvas: canvas mode again.
      pointer(viewport(), "pointerdown", { button: 0, buttons: 1 });
      key(viewport(), { key: "2", code: "Digit2" });
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
      // The wheel over the inspector is its own: the canvas does not move.
      const before = activeCamera();
      expect(wheel(inspector().content!, { deltaY: 120 }).defaultPrevented).toBe(false);
      await settle();
      expect(activeCamera()).toEqual(before);
    } finally {
      await screen.unmount();
    }
  });

  it("never changes a thread's own dock flag, with the inspector open or closed", async () => {
    const desktopId = seedDesktop(3);
    // The third chat has no saved dock preference.
    useRightDockStore.getState().openPane(THREADS[0]!, { kind: "subagents" });
    useRightDockStore.getState().openPane(THREADS[1]!, { kind: "backgroundTasks" });
    useRightDockStore.getState().setDockOpen(THREADS[1]!, false);
    const flags = () => THREADS.slice(0, 3).map((id) => threadDock(id!).open);
    expect(flags()).toEqual([true, false, false]);
    const screen = await mount();
    try {
      await panesShown(3);
      // Closed inspector: the open flag of the focused chat stays as it was.
      expect(inspector().open).toBe(false);
      expect(flags()).toEqual([true, false, false]);
      // Open it, move along the panes, toggle tabs from a pane and from the dock.
      useInfinityStore.getState().setInspectorOpen(desktopId, true);
      await expect.poll(() => inspector().open).toBe(true);
      key(document.body, { key: "ArrowRight", code: "ArrowRight" });
      await expect.poll(() => inspector().tabs).toEqual(["Background tasks"]);
      await expect.element(page.getByTestId(`chat-${THREADS[1]}`)).toBeInTheDocument();
      const chat = (await page.getByTestId(`chat-${THREADS[1]}`).element()) as HTMLElement;
      // Only the selected pane's header shows its side panel open.
      expect(chat.dataset.sidePanelOpen).toBe("true");
      const first = (await page.getByTestId(`chat-${THREADS[0]}`).element()) as HTMLElement;
      expect(first.dataset.sidePanelOpen).toBe("false");
      const toggleDiff = Array.from(chat.querySelectorAll("button")).find(
        (button) => button.textContent === "Toggle diff",
      )!;
      toggleDiff.click();
      await expect.poll(() => inspector().tabs).toEqual(["Background tasks", "Diff"]);
      toggleDiff.click();
      await expect.poll(() => inspectorOpen()).toBe(false);
      expect(chat.dataset.sidePanelOpen).toBe("false");
      key(document.body, { key: "ArrowRight", code: "ArrowRight" });
      useInfinityStore.getState().setInspectorOpen(desktopId, true);
      await expect.poll(() => inspector().open).toBe(true);
      // Something that opens the thread's own dock (a /side command) shows in the inspector,
      // and the thread's flag goes back to what it was.
      useInfinityStore.getState().setInspectorOpen(desktopId, false);
      await expect.poll(() => inspector().open).toBe(false);
      useRightDockStore.getState().openPane(THREADS[2]!, { kind: "subagents" });
      await expect.poll(() => inspectorOpen()).toBe(true);
      // Every flag is still what the chats had before Infinity.
      expect(flags()).toEqual([true, false, false]);
      // Tabs changed as usual.
      expect(threadDock(THREADS[1]!).panes.map((pane) => pane.kind)).toEqual([
        "backgroundTasks",
        "diff",
      ]);
    } finally {
      await screen.unmount();
    }
    expect(flags()).toEqual([true, false, false]);
  });

  it("toggles a terminal tab from a pane and collapses when the last tab closes", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      const chat = (await page.getByTestId(`chat-${THREADS[0]}`).element()) as HTMLElement;
      const toggleTerminal = Array.from(chat.querySelectorAll("button")).find(
        (button) => button.textContent === "Toggle terminal",
      )!;
      const kinds = () => threadDock(THREADS[0]!).panes.map((pane) => pane.kind);
      // The terminal command (⌘⌥J in a chat) opens the inspector on a terminal tab.
      toggleTerminal.click();
      await expect.poll(() => inspector().tabs).toEqual(["Terminal"]);
      expect(inspectorOpen()).toBe(true);
      // With the terminal showing it hides the inspector and keeps the tab.
      toggleTerminal.click();
      await expect.poll(() => inspectorOpen()).toBe(false);
      expect(kinds()).toEqual(["terminal"]);
      // Again: the same tab comes back, not a second terminal.
      toggleTerminal.click();
      await expect.poll(() => inspectorOpen()).toBe(true);
      expect(kinds()).toEqual(["terminal"]);
      // The thread's own flag (how its dock opens in a normal chat) never moved.
      expect(threadDock(THREADS[0]!).open).toBe(false);
      // Closing the last tab collapses the inspector, as a chat's dock does.
      useRightDockStore.getState().removePane(THREADS[0]!, threadDock(THREADS[0]!).panes[0]!.id);
      useRightDockStore.getState().openPane(THREADS[0]!, { kind: "subagents" });
      await expect.poll(() => inspector().tabs).toEqual(["Subagents"]);
      await page.getByRole("button", { name: "Close Subagents", exact: true }).click();
      await expect.poll(() => inspectorOpen()).toBe(false);
      expect(kinds()).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it("opens and closes the inspector on the desktop shown, never on another one", async () => {
    const firstId = seedDesktop(2);
    useInfinityStore.getState().setInspectorOpen(firstId, true);
    const secondId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().addThreadPane(THREADS[2]!, secondId);
    useInfinityStore.getState().setActiveDesktop(firstId);
    const desktopOpen = (id: string) =>
      useInfinityStore.getState().desktops.find((entry) => entry.id === id)?.inspectorOpen ?? false;
    const screen = await mount();
    try {
      await expect.poll(() => inspector().open).toBe(true);
      useInfinityStore.getState().setActiveDesktop(secondId);
      await expect.poll(() => inspector().open).toBe(false);
      expect(desktopOpen(firstId)).toBe(true);
      expect(desktopOpen(secondId)).toBe(false);
      useInfinityStore.getState().setActiveDesktop(firstId);
      await expect.poll(() => inspector().open).toBe(true);
      expect(desktopOpen(secondId)).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("types the keys pressed before the caret lands into the composer, never as canvas keys", async () => {
    seedDesktop(3);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[0]}`)).toBeInTheDocument();
      const before = activeCamera();
      // Enter asks for the caret; the stand-in composer never takes it, like a slow mount.
      key(document.body, { key: "Enter", code: "Enter" });
      await expect.poll(() => focusRequests(THREADS[0]!)).toBe(1);
      for (const [name, code] of [
        ["f", "KeyF"],
        ["2", "Digit2"],
        ["n", "KeyN"],
        [" ", "Space"],
        ["c", "KeyC"],
      ] as const) {
        expect(key(document.body, { key: name, code }).defaultPrevented).toBe(true);
      }
      // Arrows neither run nor call the typing off.
      key(document.body, { key: "ArrowRight", code: "ArrowRight" });
      expect(document.querySelector("[data-infinity-full-screen]")).toBeNull();
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
      expect(activeCamera()).toEqual(before);
      expect(focusCancels()).toBe(0);
      expect(useComposerDraftStore.getState().draftsByThreadId[THREADS[0]!]?.prompt).toBe("f2n c");
      // Past the window, the keys are the canvas's again.
      await new Promise((resolve) => setTimeout(resolve, 1600));
      key(document.body, { key: "2", code: "Digit2" });
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
    } finally {
      await screen.unmount();
    }
  });

  it("keeps keys typed while a new pane is created for its composer", async () => {
    seedDesktop(1);
    let resolveThread: ((id: ThreadId) => void) | null = null;
    fixture.newThread.mockReturnValue(
      new Promise<ThreadId>((resolve) => {
        resolveThread = resolve;
      }),
    );
    const screen = await mount();
    try {
      await panesShown(1);
      await page.getByRole("button", { name: "New thread" }).click();
      key(document.body, { key: "h", code: "KeyH" });
      key(document.body, { key: "i", code: "KeyI" });
      expect(document.querySelector("[data-infinity-full-screen]")).toBeNull();
      resolveThread!(THREADS[4]!);
      await expect.poll(() => activeDesktop().panes.length).toBe(2);
      await expect
        .poll(() => useComposerDraftStore.getState().draftsByThreadId[THREADS[4]!]?.prompt)
        .toBe("hi");
    } finally {
      await screen.unmount();
    }
  });

  it("removes panes whose chat is gone, and lets a static pane be closed", async () => {
    seedDesktop(6, { x: 8, y: 8, zoom: 0.5 });
    // The sixth chat has neither a saved thread nor a draft.
    const shells = { ...useStore.getState().threadShellById };
    delete shells[THREADS[5]!];
    useStore.setState({ threadShellById: shells, threadsHydrated: true } as never);
    const screen = await mount();
    try {
      await panesShown(6);
      // The gone chat takes no place in the live budget.
      expect(useInfinityStore.getState().liveThreadIds).not.toContain(THREADS[5]);
      await expect
        .poll(() => activeDesktop().panes.some((pane) => pane.threadId === THREADS[5]), {
          timeout: 4000,
        })
        .toBe(false);
      // A static copy (beyond the live budget) has the live header's close control.
      const staticPane = paneElement(4);
      expect(staticPane.querySelector("[data-infinity-static-pane]")).not.toBeNull();
      staticPane.querySelector<HTMLButtonElement>('button[aria-label="Close chat"]')!.click();
      await expect.poll(() => activeDesktop().panes.length).toBe(4);
      expect(useStore.getState().threadShellById?.[THREADS[4]!]).toBeDefined();
    } finally {
      await screen.unmount();
    }
  });

  it("brings a pane opened from the sidebar into view, new or already there", async () => {
    const desktopId = seedDesktop(2);
    // The camera far away from every pane.
    useInfinityStore.getState().setDesktopCamera(desktopId, { x: 5000, y: 5000, zoom: 1 });
    const screen = await mount();
    try {
      await expect.poll(() => viewport().getBoundingClientRect().width).toBeGreaterThan(0);
      openThreadInInfinity(THREADS[1]!, desktopId);
      const pane = activeDesktop().panes[1]!;
      await expect
        .poll(() => infinityCellVisibleShare(activeCamera(), METRICS, pane))
        .toBeGreaterThan(0.99);
      expect(focusedPane()?.id).toBe(pane.id);
      useInfinityStore.getState().setDesktopCamera(desktopId, { x: -5000, y: 5000, zoom: 1 });
      openThreadInInfinity(THREADS[4]!, desktopId);
      const added = activeDesktop().panes.find((entry) => entry.threadId === THREADS[4])!;
      await expect
        .poll(() => infinityCellVisibleShare(activeCamera(), METRICS, added))
        .toBeGreaterThan(0.99);
    } finally {
      await screen.unmount();
    }
  });

  it("names the inspected thread for its detail lease while the inspector shows it", async () => {
    const desktopId = seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      expect(useInfinityStore.getState().inspectedThreadId).toBeNull();
      useInfinityStore.getState().setInspectorOpen(desktopId, true);
      await expect.poll(() => useInfinityStore.getState().inspectedThreadId).toBe(THREADS[0]);
      key(document.body, { key: "ArrowRight", code: "ArrowRight" });
      await expect.poll(() => useInfinityStore.getState().inspectedThreadId).toBe(THREADS[1]);
      useInfinityStore.getState().setInspectorOpen(desktopId, false);
      await expect.poll(() => useInfinityStore.getState().inspectedThreadId).toBeNull();
    } finally {
      await screen.unmount();
    }
    expect(useInfinityStore.getState().inspectedThreadId).toBeNull();
  });

  it("follows only the dragging pointer and ends the drag when its capture is lost", async () => {
    seedDesktop(2, { x: 8, y: 8, zoom: 1 });
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[0]}`)).toBeInTheDocument();
      const handle = paneElement(0).querySelector<HTMLElement>('[title="Move pane"]')!;
      const box = handle.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      pointer(handle, "pointerdown", { button: 0, buttons: 1, clientX: x, clientY: y });
      // Another pointer does not move the pane.
      pointer(window, "pointermove", { pointerId: 9, buttons: 1, clientX: x, clientY: y + 700 });
      expect(paneElement(0).style.transform).toBe("");
      pointer(window, "pointermove", { buttons: 1, clientX: x, clientY: y + 300 });
      expect(paneElement(0).style.transform).not.toBe("");
      // The capture lost (a release the canvas never saw): the drag ends, nothing stays armed.
      viewport().dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1 }));
      expect(paneElement(0).style.transform).toBe("");
      expect(document.body.style.userSelect).toBe("");
      expect(activeDesktop().panes[0]).toMatchObject({ col: 0, row: 0 });
      // The wheel pans again (no gesture holds the camera).
      const before = activeCamera();
      wheel(viewport(), { deltaX: 25 });
      await expect.poll(() => activeCamera().x).toBeCloseTo(before.x - 25, 6);
    } finally {
      await screen.unmount();
    }
  });

  it("leaves keys to an input method that is composing", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      const composing = key(document.body, { key: "f", code: "KeyF", isComposing: true });
      expect(composing.defaultPrevented).toBe(false);
      expect(document.querySelector("[data-infinity-full-screen]")).toBeNull();
      const composer = (await page
        .getByTestId(`composer-${THREADS[0]}`)
        .element()) as HTMLTextAreaElement;
      composer.focus();
      // Esc cancelling a composition keeps the caret where it is.
      key(composer, { key: "Escape", code: "Escape", isComposing: true });
      await settle();
      expect(document.activeElement).toBe(composer);
    } finally {
      await screen.unmount();
    }
  });

  it("gives keys back to the canvas after a press on the route's top bar", async () => {
    const desktopId = seedDesktop(2);
    useInfinityStore.getState().setInspectorOpen(desktopId, true);
    const screen = await mount();
    try {
      // The canvas has measured itself (its keys need the camera) and the inspector shows.
      await panesShown(2);
      await expect.poll(() => inspector().open).toBe(true);
      pointer(page.getByTestId("route-header").element(), "pointerdown", {
        button: 0,
        buttons: 1,
      });
      key(document.body, { key: "2", code: "Digit2" });
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
    } finally {
      await screen.unmount();
    }
  });

  it("acts once on a held key, except moving between panes", async () => {
    seedDesktop(3);
    const screen = await mount();
    try {
      await panesShown(3);
      key(document.body, { key: "f", code: "KeyF", repeat: true });
      expect(document.querySelector("[data-infinity-full-screen]")).toBeNull();
      key(document.body, { key: "ArrowRight", code: "ArrowRight", repeat: true });
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
      // Enter held: its repeats never reach the composer it opened.
      key(document.body, { key: "Enter", code: "Enter" });
      await expect.element(page.getByTestId(`composer-${THREADS[1]}`)).toBeInTheDocument();
      const composer = (await page
        .getByTestId(`composer-${THREADS[1]}`)
        .element()) as HTMLTextAreaElement;
      composer.focus();
      expect(key(composer, { key: "Enter", code: "Enter", repeat: true }).defaultPrevented).toBe(
        true,
      );
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
      expect(key(composer, { key: "Enter", code: "Enter" }).defaultPrevented).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("shows desktops by their count alone in a narrow top bar, and keeps every control", async () => {
    seedDesktop(2);
    useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().setActiveDesktop(useInfinityStore.getState().desktops[0]!.id);
    const screen = await mount({ width: 600 });
    try {
      await panesShown(2);
      // The test's top bar is a size container as wide as the canvas, like the route's.
      const chip = await page.getByRole("button", { name: /^Desktop 1, 2 panes$/ }).element();
      const name = [...chip.querySelectorAll("span")].find(
        (span) => span.textContent === "Desktop 1",
      )!;
      expect(name.getBoundingClientRect().width).toBe(0);
      expect(chip.textContent).toContain("2");
      for (const label of [
        "New thread",
        "Centered",
        "Open right sidebar",
        "New desktop",
        "Zoom in",
      ]) {
        const control = page.getByRole("button", { name: label }).element().getBoundingClientRect();
        expect(control.width).toBeGreaterThan(0);
      }
    } finally {
      await screen.unmount();
    }
  });

  it("scrolls crowded desktops to the active one without losing the add button", async () => {
    const store = useInfinityStore.getState();
    const first = store.desktops[0]!.id;
    for (let i = 0; i < 18; i++) store.addDesktop();
    const screen = await mount({ width: 900 });
    try {
      const add = page.getByRole("button", { name: "New desktop" }).element();
      const last = page.getByRole("button", { name: /^Desktop 19,/ }).element();
      const strip = last.parentElement!;
      await expect.poll(() => strip.scrollLeft).toBeGreaterThan(0);
      expect(last.getBoundingClientRect().right).toBeLessThanOrEqual(
        add.getBoundingClientRect().left + 1,
      );
      expect(add.getBoundingClientRect().right).toBeLessThanOrEqual(
        viewport().getBoundingClientRect().right + 1,
      );
      store.setActiveDesktop(first);
      await expect.poll(() => strip.scrollLeft).toBeLessThan(1);
    } finally {
      await screen.unmount();
    }
  });

  it("opens the inspector at a normal chat dock's default width", async () => {
    const desktopId = seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      useInfinityStore.getState().setInspectorOpen(desktopId, true);
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      // The dock's declared default: max(28rem, 50vw - 8rem).
      const expected = Math.max(28 * rem, window.innerWidth / 2 - 8 * rem);
      await expect
        .poll(
          () =>
            document
              .querySelector<HTMLElement>("[data-slot='sidebar-gap']")!
              .getBoundingClientRect().width,
          { timeout: 3000 },
        )
        .toBeCloseTo(expected, 0);
    } finally {
      await screen.unmount();
    }
  });

  it("keeps the canvas and its chats mounted behind a maximized inspector", async () => {
    const desktopId = seedDesktop(2);
    useRightDockStore.getState().openPane(THREADS[0]!, { kind: "subagents" });
    useInfinityStore.getState().setInspectorOpen(desktopId, true);
    const screen = await mount();
    try {
      await expect.poll(() => inspector().tabs).toEqual(["Subagents"]);
      await settle();
      const chat = await page.getByTestId(`chat-${THREADS[0]}`).element();
      const width = viewport().getBoundingClientRect().width;
      inspector()
        .content!.querySelector<HTMLButtonElement>('button[aria-label="Maximize panel"]')!
        .click();
      await expect.poll(() => inspector().content?.closest("[data-dock-maximized]")).not.toBeNull();
      await settle();
      expect(viewport().getBoundingClientRect().width).toBeCloseTo(width, 0);
      expect(await page.getByTestId(`chat-${THREADS[0]}`).element()).toBe(chat);
    } finally {
      await screen.unmount();
    }
  });

  it("snaps a dragged pane to the nearest free cell", async () => {
    seedDesktop(3, { x: 8, y: 8, zoom: 1 });
    const screen = await mount();
    try {
      await panesShown(3);
      await expect.element(page.getByTestId(`chat-${THREADS[0]}`)).toBeInTheDocument();
      const handle = paneElement(0).querySelector<HTMLElement>('[title="Move pane"]')!;
      const start = handle.getBoundingClientRect();
      const x = start.left + start.width / 2;
      const y = start.top + start.height / 2;
      handle.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          buttons: 1,
          pointerId: 1,
          clientX: x,
          clientY: y,
        }),
      );
      // Most of a cell down, onto an empty row: the pane lands in (0, 1).
      for (const step of [100, 400, 700]) {
        window.dispatchEvent(
          new PointerEvent("pointermove", {
            pointerId: 1,
            buttons: 1,
            clientX: x,
            clientY: y + step,
          }),
        );
      }
      window.dispatchEvent(
        new PointerEvent("pointerup", { pointerId: 1, clientX: x, clientY: y + 700 }),
      );
      await expect.poll(() => activeDesktop().panes[0]).toMatchObject({ col: 0, row: 1 });
      // Onto an occupied cell (pane 2's): it takes the nearest free one instead.
      const again = paneElement(0).querySelector<HTMLElement>('[title="Move pane"]')!;
      const from = again.getBoundingClientRect();
      const fx = from.left + from.width / 2;
      const fy = from.top + from.height / 2;
      again.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          buttons: 1,
          pointerId: 2,
          clientX: fx,
          clientY: fy,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerId: 2,
          buttons: 1,
          clientX: fx + 459,
          clientY: fy - 780,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", { pointerId: 2, clientX: fx + 459, clientY: fy - 780 }),
      );
      await expect
        .poll(() => new Set(activeDesktop().panes.map((entry) => `${entry.col}:${entry.row}`)).size)
        .toBe(3);
      expect(activeDesktop().panes[0]).not.toMatchObject({ col: 1, row: 0 });
    } finally {
      await screen.unmount();
    }
  });

  it("switches desktops from the pager and the Space keybindings, each with its own camera", async () => {
    const firstId = seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      await page.getByRole("button", { name: "New desktop" }).click();
      const secondId = useInfinityStore.getState().activeDesktopId;
      expect(secondId).not.toBe(firstId);
      await expect.element(page.getByTestId(`chat-${THREADS[0]}`)).not.toBeInTheDocument();
      await expect.element(page.getByTestId("empty-landing-heading")).toBeVisible();
      const press = (keyName: string) =>
        key(document.body, {
          key: keyName,
          altKey: true,
          metaKey: isMac,
          ctrlKey: !isMac,
        });
      press("ArrowLeft");
      await expect.poll(() => useInfinityStore.getState().activeDesktopId).toBe(firstId);
      await expect.element(page.getByTestId(`chat-${THREADS[0]}`)).toBeInTheDocument();
      press("ArrowRight");
      await expect.poll(() => useInfinityStore.getState().activeDesktopId).toBe(secondId);
      // No wrap past the last desktop.
      press("ArrowRight");
      expect(useInfinityStore.getState().activeDesktopId).toBe(secondId);
      await page.getByRole("button", { name: /^Desktop 1, 2 panes$/ }).click();
      expect(useInfinityStore.getState().activeDesktopId).toBe(firstId);
      expect(activeCamera()).toEqual(centreInfinityCamera({ col: 0, row: 0 }, 1, METRICS));
    } finally {
      await screen.unmount();
    }
  });

  it("keeps each wheel gesture on what it started on: a pan stays a pan over the focused chat, a scroll stays the chat's", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      await expect.element(page.getByTestId(`chat-${THREADS[1]}`)).toBeInTheDocument();
      const focused = await page.getByTestId(`transcript-${THREADS[0]}`).element();
      const before = activeCamera();
      // Starts on the canvas, then the pointer crosses onto the focused chat: still a pan.
      expect(wheel(viewport(), { deltaY: 20 }).defaultPrevented).toBe(true);
      expect(wheel(focused, { deltaY: 20 }).defaultPrevented).toBe(true);
      await expect.poll(() => activeCamera().y).toBeCloseTo(before.y - 40, 6);
      await settle();
      // Starts over the focused chat: the chat's, also once the pointer leaves it.
      const panned = activeCamera();
      expect(wheel(focused, { deltaY: 20 }).defaultPrevented).toBe(false);
      expect(wheel(viewport(), { deltaY: 20 }).defaultPrevented).toBe(false);
      await settle();
      expect(activeCamera()).toEqual(panned);
      // A clearly sideways gesture over the focused chat moves the canvas.
      expect(wheel(focused, { deltaX: 30, deltaY: 2 }).defaultPrevented).toBe(true);
      await expect.poll(() => activeCamera().x).toBeCloseTo(panned.x - 30, 6);
    } finally {
      await screen.unmount();
    }
  });

  it("sets every pane's width from the gutter handle, keeping the dragged pane's left edge, and resets on double click", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      const handle = document.querySelector<HTMLElement>(
        `[data-infinity-pane-resize="${activeDesktop().panes[1]!.id}"]`,
      )!;
      expect(handle).not.toBeNull();
      const leftEdge = paneElement(1).getBoundingClientRect().left;
      const box = handle.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      pointer(handle, "pointerdown", { clientX: x, clientY: y, button: 0 });
      pointer(handle, "pointermove", { clientX: x + 60, clientY: y });
      // While it drags, every pane follows and the dragged one keeps its left edge.
      await expect
        .poll(() => paneElement(0).getBoundingClientRect().width)
        .toBeCloseTo(INFINITY_CELL_WIDTH + 60, 0);
      expect(paneElement(1).getBoundingClientRect().width).toBeCloseTo(INFINITY_CELL_WIDTH + 60, 0);
      expect(paneElement(1).getBoundingClientRect().left).toBeCloseTo(leftEdge, 0);
      pointer(handle, "pointerup", { clientX: x + 60, clientY: y });
      // Released: the width is the store's (and the geometry's), the camera committed.
      await expect.poll(() => useInfinityStore.getState().paneWidth).toBe(INFINITY_CELL_WIDTH + 60);
      expect(infinityCellWidth()).toBe(INFINITY_CELL_WIDTH + 60);
      expect(paneElement(1).getBoundingClientRect().left).toBeCloseTo(leftEdge, 0);
      // A double click brings back the default, the same edge still in place.
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      await expect.poll(() => useInfinityStore.getState().paneWidth).toBe(INFINITY_CELL_WIDTH);
      await expect
        .poll(() => paneElement(0).getBoundingClientRect().width)
        .toBeCloseTo(INFINITY_CELL_WIDTH, 0);
      expect(paneElement(1).getBoundingClientRect().left).toBeCloseTo(leftEdge, 0);
    } finally {
      useInfinityStore.getState().setPaneWidth(INFINITY_CELL_WIDTH);
      await screen.unmount();
    }
  });
});

/** ⌘ (Ctrl elsewhere) with a key, on whatever has focus. */
function modKey(keyName: string, init: KeyboardEventInit = {}) {
  return key(document.activeElement ?? document.body, {
    key: keyName,
    metaKey: isMac,
    ctrlKey: !isMac,
    ...init,
  });
}

/** Thread summaries for the sidebar's status pills (only the fields they read). */
function seedSummaries(fields: Record<string, Record<string, unknown>>) {
  useStore.setState({
    sidebarThreadSummaryById: Object.fromEntries(
      Object.entries(fields).map(([id, extra]) => [
        id,
        { id, hasPendingApprovals: false, hasPendingUserInput: false, session: null, ...extra },
      ]),
    ) as never,
  });
}

const cellsOf = () => activeDesktop().panes.map((pane) => [pane.col, pane.row]);
const markers = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-infinity-edge-indicator]"));

describe("InfinityCanvas layout history and tools", () => {
  it("undoes and redoes a close with ⌘Z and ⇧⌘Z, and from the close's Undo toast", async () => {
    seedDesktop(3);
    const screen = await mount();
    try {
      await panesShown(3);
      await expect.element(page.getByTestId(`chat-${THREADS[1]}`)).toBeInTheDocument();
      const closed = activeDesktop().panes[1]!;
      const closeButton = Array.from(paneElement(1).querySelectorAll("button")).find(
        (button) => button.textContent === "Close chat",
      )!;
      closeButton.click();
      await expect.poll(() => activeDesktop().panes.length).toBe(2);
      await expect.element(page.getByText("Pane closed.")).toBeVisible();
      viewport().focus();
      expect(modKey("z").defaultPrevented).toBe(true);
      await expect.poll(() => activeDesktop().panes.length).toBe(3);
      expect(activeDesktop().panes.find((pane) => pane.id === closed.id)).toMatchObject({
        col: closed.col,
        row: closed.row,
      });
      modKey("z", { shiftKey: true });
      await expect.poll(() => activeDesktop().panes.length).toBe(2);
      // The toast's Undo is the same step.
      await page.getByRole("button", { name: "Undo" }).click();
      await expect.poll(() => activeDesktop().panes.length).toBe(3);
      await expect.element(page.getByText("Pane closed.")).not.toBeInTheDocument();
      // Typing mode: ⌘Z is the composer's.
      const composer = await page.getByTestId(`composer-${THREADS[0]}`).element();
      (composer as HTMLTextAreaElement).focus();
      expect(modKey("z").defaultPrevented).toBe(false);
      expect(activeDesktop().panes).toHaveLength(3);
    } finally {
      await screen.unmount();
    }
  });

  it("brings a deleted desktop back in place, with its panes and camera, from its Undo toast and ⌘Z", async () => {
    const firstId = seedDesktop(1);
    const secondId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().addThreadPane(THREADS[1]!, secondId);
    const camera = { x: 120, y: 80, zoom: 0.5 };
    useInfinityStore.getState().setDesktopCamera(secondId, camera);
    const thirdId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().setActiveDesktop(secondId);
    const screen = await mount();
    try {
      await panesShown(1);
      deleteInfinityDesktopWithUndo(secondId);
      await expect
        .poll(() => useInfinityStore.getState().desktops.map((desktop) => desktop.id))
        .toEqual([firstId, thirdId]);
      await page.getByRole("button", { name: "Undo" }).click();
      await expect
        .poll(() => useInfinityStore.getState().desktops.map((desktop) => desktop.id))
        .toEqual([firstId, secondId, thirdId]);
      expect(useInfinityStore.getState().activeDesktopId).toBe(secondId);
      expect(activeCamera()).toEqual(camera);
      expect(activeDesktop().panes.map((pane) => pane.threadId)).toEqual([THREADS[1]]);
      // And with ⌘Z in canvas mode.
      deleteInfinityDesktopWithUndo(secondId);
      await expect.poll(() => useInfinityStore.getState().desktops).toHaveLength(2);
      viewport().focus();
      modKey("z");
      await expect.poll(() => useInfinityStore.getState().activeDesktopId).toBe(secondId);
      expect(useInfinityStore.getState().desktops.map((desktop) => desktop.id)).toEqual([
        firstId,
        secondId,
        thirdId,
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it("tidies a desktop from its chip's Tidy up submenu, as one step ⌘Z undoes", async () => {
    const desktopId = seedDesktop(3);
    useInfinityStore.getState().movePane(desktopId, activeDesktop().panes[0]!.id, {
      col: 4,
      row: 2,
    });
    let shown: unknown = null;
    fixture.contextMenu = {
      show: async (items) => {
        shown = items;
        return "tidy:compact";
      },
    };
    const screen = await mount();
    try {
      // The pane moved far away is off screen.
      await panesShown(2);
      const before = cellsOf();
      expect(before).toEqual([
        [4, 2],
        [1, 0],
        [2, 0],
      ]);
      const chip = await page.getByRole("button", { name: /^Desktop 1, 3 panes$/ }).element();
      chip.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
      // One parent row with the layouts as its submenu.
      await expect.poll(() => shown).not.toBeNull();
      expect(shown).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "tidy",
            label: "Tidy up",
            children: [
              expect.objectContaining({ id: "tidy:compact", label: "Compact" }),
              expect.objectContaining({ id: "tidy:stacked", label: "Stacked" }),
              expect.objectContaining({ id: "tidy:status", label: "By status" }),
              expect.objectContaining({ id: "tidy:recent", label: "By recent activity" }),
            ],
          }),
        ]),
      );
      // Reading order from the layout's top-left, three to a row.
      await expect.poll(cellsOf).toEqual([
        [3, 0],
        [1, 0],
        [2, 0],
      ]);
      viewport().focus();
      modKey("z");
      await expect.poll(cellsOf).toEqual(before);
    } finally {
      await screen.unmount();
    }
  });

  it("glides tidied panes to their cells, except under reduced motion", async () => {
    const desktopId = seedDesktop(3);
    useInfinityStore.getState().movePane(desktopId, activeDesktop().panes[2]!.id, {
      col: 0,
      row: 1,
    });
    const screen = await mount();
    try {
      await panesShown(3);
      const order = activeDesktop().panes.map((pane) => pane.id);
      // Reduced motion (this file's default): the panes simply land.
      useInfinityStore.getState().tidyDesktop(desktopId, order.toReversed());
      // The third pane goes from row 1 to row 0.
      await expect.poll(() => paneElement(2).style.top).toBe("0px");
      expect(document.querySelector("[data-infinity-pane]")!.getAnimations()).toHaveLength(0);
      useInfinityStore.getState().undo();
      // Rendered back where it was before motion comes back on.
      await expect.poll(() => paneElement(2).style.top).not.toBe("0px");
      vi.mocked(window.matchMedia).mockImplementation(
        (query: string) =>
          ({
            matches: false,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
            addListener: () => {},
            removeListener: () => {},
            onchange: null,
            dispatchEvent: () => false,
          }) as MediaQueryList,
      );
      useInfinityStore.getState().tidyDesktop(desktopId, order.toReversed());
      await expect
        .poll(() =>
          Array.from(document.querySelectorAll<HTMLElement>("[data-infinity-pane]")).some(
            (element) => element.getAnimations().length > 0,
          ),
        )
        .toBe(true);
    } finally {
      await screen.unmount();
    }
  });

  it("connects a pane to another chat by drafting a message that mentions it", async () => {
    seedDesktop(2);
    useInfinityStore.getState().addDesktop();
    // On two desktops, listed once; the pane's own chat is not offered.
    const otherDesktop = activeDesktop().id;
    useInfinityStore.getState().addThreadPane(THREADS[1]!, otherDesktop);
    useInfinityStore.getState().addThreadPane(THREADS[2]!, otherDesktop);
    useInfinityStore.getState().setActiveDesktop(useInfinityStore.getState().desktops[0]!.id);
    const shells = useStore.getState().threadShellById!;
    useStore.setState({
      threadIds: Object.keys(shells) as ThreadId[],
      sidebarThreadSummaryById: shells as never,
    });
    const screen = await mount();
    try {
      await panesShown(2);
      const before = focusRequests(THREADS[0]!);
      const connect = paneElement(0).querySelector<HTMLElement>(
        'button[aria-label="Connect to…"]',
      )!;
      connect.click();
      const input = page.getByPlaceholder("Connect to another chat on the canvas");
      await expect.element(input).toBeVisible();
      await expect
        .poll(() =>
          Array.from(document.querySelectorAll('[role="option"]'), (option) =>
            option.textContent?.replace(/Desktop \d/, "").trim(),
          ),
        )
        .toEqual([`Chat ${THREADS[1]}`, `Chat ${THREADS[2]}`]);
      await userEvent.keyboard("{Escape}");
      await expect.element(input).not.toBeInTheDocument();
      expect(document.activeElement).toBe(viewport());
      expect(useComposerDraftStore.getState().draftsByThreadId[THREADS[0]!]).toBeUndefined();
      connect.click();
      await expect.element(input).toBeVisible();
      await userEvent.keyboard("{Enter}");
      await expect.element(input).not.toBeInTheDocument();
      const draft = useComposerDraftStore.getState().draftsByThreadId[THREADS[0]!];
      expect(draft?.prompt).toContain(`Work with @"Chat ${THREADS[1]}" on this.`);
      expect(draft?.mentions).toEqual([
        { name: `Chat ${THREADS[1]}`, path: `thread://${THREADS[1]}` },
      ]);
      expect(focusRequests(THREADS[0]!)).toBeGreaterThan(before);
      // Closing the picker never hands the caret back to the header.
      expect(document.activeElement?.closest("header")).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it("jumps to any pane from the / picker, across desktops, and Esc goes back to the canvas", async () => {
    const firstId = seedDesktop(2);
    const secondId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().addThreadPane(THREADS[2]!, secondId);
    useInfinityStore.getState().setActiveDesktop(firstId);
    const screen = await mount();
    try {
      await panesShown(2);
      viewport().focus();
      expect(key(viewport(), { key: "/" }).defaultPrevented).toBe(true);
      const input = page.getByPlaceholder("Jump to a pane");
      await expect.element(input).toBeVisible();
      // The active desktop's panes first, then the others.
      await expect
        .poll(() =>
          Array.from(document.querySelectorAll('[role="option"]'), (option) =>
            option.textContent?.replace("Desktop 1", "").replace("Desktop 2", "").trim(),
          ),
        )
        .toEqual([`Chat ${THREADS[0]}`, `Chat ${THREADS[1]}`, `Chat ${THREADS[2]}`]);
      await input.fill(String(THREADS[2]));
      await expect.poll(() => document.querySelectorAll('[role="option"]').length).toBe(1);
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => useInfinityStore.getState().activeDesktopId).toBe(secondId);
      expect(focusedPane()?.threadId).toBe(THREADS[2]);
      await expect.element(input).not.toBeInTheDocument();
      // Esc closes it, back in canvas mode.
      viewport().focus();
      key(viewport(), { key: "/" });
      await expect.element(page.getByPlaceholder("Jump to a pane")).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByPlaceholder("Jump to a pane")).not.toBeInTheDocument();
      expect(useInfinityStore.getState().activeDesktopId).toBe(secondId);
      expect(document.activeElement?.closest("input, textarea")).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it("opens the shortcuts sheet with ?, never while typing", async () => {
    seedDesktop(1);
    const requests = vi.fn();
    const stop = subscribeShortcutsDialogRequests(requests);
    const screen = await mount();
    try {
      await panesShown(1);
      viewport().focus();
      key(viewport(), { key: "?", shiftKey: true });
      expect(requests).toHaveBeenCalledTimes(1);
      const composer = await page.getByTestId(`composer-${THREADS[0]}`).element();
      (composer as HTMLTextAreaElement).focus();
      key(composer, { key: "?", shiftKey: true });
      expect(requests).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      await screen.unmount();
    }
  });
});

describe("InfinityCanvas attention and orchestration children", () => {
  it("focuses the next pane needing attention with ⌘⌥A, here first, then on other desktops", async () => {
    const firstId = seedDesktop(3);
    const secondId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().addThreadPane(THREADS[3]!, secondId);
    useInfinityStore.getState().setActiveDesktop(firstId);
    seedSummaries({
      [THREADS[2]!]: { hasPendingApprovals: true },
      [THREADS[3]!]: { hasPendingApprovals: true },
    });
    const screen = await mount();
    try {
      await panesShown(3);
      const next = () =>
        key(document.body, { key: "a", altKey: true, metaKey: isMac, ctrlKey: !isMac });
      expect(next().defaultPrevented).toBe(true);
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[2]);
      next();
      await expect.poll(() => useInfinityStore.getState().activeDesktopId).toBe(secondId);
      expect(focusedPane()?.threadId).toBe(THREADS[3]);
      next();
      await expect.poll(() => useInfinityStore.getState().activeDesktopId).toBe(firstId);
      expect(focusedPane()?.threadId).toBe(THREADS[2]);
    } finally {
      await screen.unmount();
    }
  });

  it("marks panes needing attention out of view at the edge, merged, and reveals the nearest on click", async () => {
    seedDesktop(7);
    seedSummaries({
      [THREADS[5]!]: { hasPendingApprovals: true },
      [THREADS[6]!]: { hasPendingApprovals: true },
    });
    const screen = await mount();
    try {
      await panesShown(4);
      await expect.poll(() => markers().length).toBe(1);
      const marker = markers()[0]!;
      expect(marker.textContent).toBe("2");
      const canvasBox = viewport().getBoundingClientRect();
      const box = marker.getBoundingClientRect();
      // At the right edge, clear of the minimap's corner and of the dock.
      expect(box.right).toBeLessThanOrEqual(canvasBox.right);
      expect(box.right).toBeGreaterThan(canvasBox.right - 60);
      const corner = document.querySelector("[data-infinity-corner]")!.getBoundingClientRect();
      expect(box.bottom <= corner.top || box.right <= corner.left).toBe(true);
      const dock = document
        .querySelector("[data-infinity-dock] [role=toolbar]")!
        .getBoundingClientRect();
      expect(box.bottom <= dock.top || box.left >= dock.right).toBe(true);
      marker.click();
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[5]);
      await expect
        .poll(() => infinityCellVisibleShare(activeCamera(), METRICS, focusedPane()!))
        .toBeGreaterThan(0);
      // Both in view now: no marker left for them.
      await expect.poll(() => markers().length).toBe(0);
    } finally {
      await screen.unmount();
    }
  });

  it("connects a child to its parent and counts the parent's working children", async () => {
    seedDesktop(2);
    seedSummaries({
      [THREADS[0]!]: {},
      [THREADS[1]!]: { parentThreadId: THREADS[0], hasLiveTailWork: true },
    });
    const screen = await mount();
    try {
      await panesShown(2);
      const [parent, child] = activeDesktop().panes;
      await expect
        .poll(() =>
          document.querySelector(`[data-infinity-connector="${parent!.id}:${child!.id}"]`),
        )
        .not.toBeNull();
      // The connector sits under the panes.
      const svg = document.querySelector("[data-infinity-connectors]")!;
      expect(
        svg.compareDocumentPosition(paneElement(0)) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      // The parent's live chrome counts its working child.
      await expect
        .poll(() =>
          paneElement(0)
            .querySelector("[data-infinity-working-children]")
            ?.getAttribute("aria-label"),
        )
        .toBe("1 child thread working");
      expect(paneElement(1).querySelector("[data-infinity-working-children]")).toBeNull();
    } finally {
      await screen.unmount();
    }
  });
});

/** The camera the world layer shows right now (a swipe previews it outside React). */
function shownCamera(): InfinityCamera {
  const match = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(
    world().style.transform,
  );
  return { x: Number(match![1]), y: Number(match![2]), zoom: Number(match![3]) };
}

const centredOn = (index: number, zoom = activeCamera().zoom) =>
  centreInfinityCamera(activeDesktop().panes[index]!, zoom, METRICS);

/** One wheel event; `wait` ms before it (a trackpad sends one per frame). */
async function swipeStep(target: Element, init: WheelEventInit, wait = 0) {
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  return wheel(target, init);
}

/** The wheel goes quiet: the swipe (and its inertial tail) is over. */
const swipeEnds = () => new Promise((resolve) => setTimeout(resolve, 220));

describe("InfinityCanvas Centered mode", () => {
  it("turns on with L and the dock's toggle, keeping the focused pane centred as focus moves", async () => {
    seedDesktop(3, { x: 40, y: 30, zoom: 1 });
    const screen = await mount();
    try {
      await panesShown(3);
      const toggle = page.getByRole("button", { name: "Centered" });
      await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
      viewport().focus();
      key(viewport(), { key: "l", code: "KeyL" });
      await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
      await expect.poll(activeCamera).toEqual(centredOn(0));
      // A click on another pane selects it, and it comes to the middle.
      pointer(paneElement(1), "pointerdown", { button: 0, buttons: 1 });
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
      await expect.poll(activeCamera).toEqual(centredOn(1));
      key(viewport(), { key: "ArrowRight", code: "ArrowRight" });
      await expect.poll(activeCamera).toEqual(centredOn(2));
      // L again, and the dock's toggle, turn it off and on.
      key(viewport(), { key: "l", code: "KeyL" });
      expect(useInfinityStore.getState().centered).toBe(false);
      await toggle.click();
      expect(useInfinityStore.getState().centered).toBe(true);
    } finally {
      await screen.unmount();
    }
  });

  it("zooms about the focused pane's middle, by keys, the dock and a pinch", async () => {
    seedDesktop(3);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(3);
      await expect.poll(activeCamera).toEqual(centredOn(0, 1));
      viewport().focus();
      modKey("-");
      await expect.poll(activeCamera).toEqual(centredOn(0, 0.75));
      await page.getByRole("button", { name: "Zoom in" }).click();
      await expect.poll(activeCamera).toEqual(centredOn(0, 1));
      // A pinch over another pane still zooms about the focused one.
      wheel(paneElement(2), { deltaY: -20, ctrlKey: true });
      const pinched = shownCamera();
      expect(pinched.zoom).toBeGreaterThan(1);
      const expected = centredOn(0, pinched.zoom);
      expect(pinched.x).toBeCloseTo(expected.x, 0);
      expect(pinched.y).toBeCloseTo(expected.y, 0);
    } finally {
      await screen.unmount();
    }
  });

  it("follows a sideways swipe, springs back short of the threshold and snaps past it", async () => {
    seedDesktop(3);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(3);
      await expect.poll(activeCamera).toEqual(centredOn(0, 1));
      const start = activeCamera();
      // Over the focused live chat too: sideways is the canvas's.
      const transcript = await page.getByTestId(`transcript-${THREADS[0]}`).element();
      expect((await swipeStep(transcript, { deltaX: 4 })).defaultPrevented).toBe(true);
      for (let index = 0; index < 5; index += 1) {
        await swipeStep(transcript, { deltaX: 4 }, 16);
      }
      // The content follows the fingers (left), 1:1, live.
      expect(shownCamera().x).toBeCloseTo(start.x - 24, 0);
      await swipeEnds();
      // Short and slow: back on the same pane.
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
      expect(shownCamera().x).toBeCloseTo(start.x, 0);
      // Past a quarter of the pitch, released: the next pane, centred.
      for (let index = 0; index < 12; index += 1) {
        await swipeStep(viewport(), { deltaX: 25 }, 16);
      }
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
      await expect.poll(activeCamera).toEqual(centredOn(1, 1));
      await swipeEnds();
    } finally {
      await screen.unmount();
    }
  });

  it("moves one pane per swipe, whatever its inertial tail, and one per mouse wheel notch burst", async () => {
    seedDesktop(4);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(4);
      // A long swipe with its tail: more than two pitches of travel, one pane.
      for (let index = 0; index < 50; index += 1) {
        await swipeStep(viewport(), { deltaX: 25 }, 8);
      }
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[1]);
      await swipeEnds();
      expect(focusedPane()?.threadId).toBe(THREADS[1]);
      // A mouse wheel: a burst of notches (Shift turns a vertical wheel sideways) steps one.
      for (let index = 0; index < 3; index += 1) {
        await swipeStep(viewport(), { deltaY: 100, shiftKey: true }, 30);
      }
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[2]);
      await swipeEnds();
      expect(focusedPane()?.threadId).toBe(THREADS[2]);
      await expect.poll(activeCamera).toEqual(centredOn(2, 1));
    } finally {
      await screen.unmount();
    }
  });

  it("routes keys to the swipe destination while the camera is still moving", async () => {
    seedDesktop(3);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(3);
      motionOn();
      for (const deltaX of [20, 20, 20, 20, 20, 20, 18, 16, 14]) wheel(viewport(), { deltaX });
      expect(focusedPane()?.threadId).toBe(THREADS[1]);
      expect(shownCamera().x).toBeGreaterThan(centredOn(1).x);
      await new Promise(requestAnimationFrame);
      key(viewport(), { key: "ArrowRight", code: "ArrowRight" });
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[2]);
      await expect.poll(activeCamera).toEqual(centredOn(2, 1));
    } finally {
      await screen.unmount();
    }
  });

  it("separates two quick swipes without a momentum tail", async () => {
    seedDesktop(4);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(4);
      motionOn();
      for (let i = 0; i < 9; i++) wheel(viewport(), { deltaX: 15 });
      await swipeStep(viewport(), { deltaX: 15 }, 125);
      for (let i = 0; i < 8; i++) wheel(viewport(), { deltaX: 15 });
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[2]);
      await expect.poll(activeCamera).toEqual(centredOn(2, 1));
    } finally {
      await screen.unmount();
    }
  });

  it("stays within the next pane during a long pull and its release", async () => {
    seedDesktop(4);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(4);
      motionOn();
      const target = centredOn(1).x;
      for (let i = 0; i < 33; i++) wheel(viewport(), { deltaX: 25 });
      expect(shownCamera().x).toBeGreaterThanOrEqual(target);
      await swipeEnds();
      expect(shownCamera().x).toBeGreaterThanOrEqual(target);
      await expect.poll(activeCamera).toEqual(centredOn(1));
    } finally {
      await screen.unmount();
    }
  });

  it("scrolls the chats up and down, the focused one or a neighbour, and pages rows anywhere else", async () => {
    const desktopId = seedDesktop(3);
    useInfinityStore.getState().movePane(desktopId, activeDesktop().panes[2]!.id, {
      col: 0,
      row: 1,
    });
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(3);
      const transcript = await page.getByTestId(`transcript-${THREADS[0]}`).element();
      // The focused chat scrolls natively: the canvas leaves the event alone.
      expect(wheel(transcript, { deltaY: 40 }).defaultPrevented).toBe(false);
      await swipeEnds();
      // So does the neighbour's, and the focus stays.
      const neighbour = await page.getByTestId(`transcript-${THREADS[1]}`).element();
      expect(wheel(neighbour, { deltaY: 40 }).defaultPrevented).toBe(false);
      await swipeEnds();
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
      // Over the canvas itself: a wheel notch down pages to the row below.
      expect(wheel(viewport(), { deltaY: 100 }).defaultPrevented).toBe(true);
      await expect.poll(() => focusedPane()?.threadId).toBe(THREADS[2]);
      await expect.poll(activeCamera).toEqual(centredOn(2, 1));
      await swipeEnds();
      // Free panning is off: nothing moved the camera off the pane.
      expect(activeCamera()).toEqual(centredOn(2, 1));
    } finally {
      await screen.unmount();
    }
  });

  it("stretches a rubber band at the row's end and springs back without another desktop", async () => {
    seedDesktop(2);
    useInfinityStore.getState().setFocusedPane(activeDesktop().id, activeDesktop().panes[1]!.id);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(2);
      await expect.poll(activeCamera).toEqual(centredOn(1, 1));
      const start = activeCamera();
      for (let index = 0; index < 3; index += 1) {
        await swipeStep(viewport(), { deltaX: 20 }, 16);
      }
      // 60px of fingers, much less of content.
      const pulled = start.x - shownCamera().x;
      expect(pulled).toBeGreaterThan(0);
      expect(pulled).toBeLessThan(40);
      await swipeEnds();
      expect(focusedPane()?.threadId).toBe(THREADS[1]);
      expect(shownCamera().x).toBeCloseTo(start.x, 0);
    } finally {
      await screen.unmount();
    }
  });

  it("switches to the next desktop past the row's end, centred on its focused pane, one per swipe", async () => {
    const firstId = seedDesktop(2);
    useInfinityStore.getState().setFocusedPane(firstId, activeDesktop().panes[1]!.id);
    const secondId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().addThreadPane(THREADS[2]!, secondId);
    useInfinityStore.getState().addThreadPane(THREADS[3]!, secondId);
    useInfinityStore.getState().setDesktopCamera(secondId, { x: 5, y: 5, zoom: 1 });
    useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().setActiveDesktop(firstId);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(2);
      const firstCamera = centredOn(1, 1);
      await expect.poll(activeCamera).toEqual(firstCamera);
      for (let index = 0; index < 30; index += 1) {
        await swipeStep(viewport(), { deltaX: 25 }, 8);
      }
      await expect.poll(() => useInfinityStore.getState().activeDesktopId).toBe(secondId);
      await swipeEnds();
      // One desktop, not the third one too.
      expect(useInfinityStore.getState().activeDesktopId).toBe(secondId);
      const focused = activeDesktop().panes.find(
        (pane) => pane.id === activeDesktop().focusedPaneId,
      )!;
      await expect.poll(activeCamera).toEqual(centreInfinityCamera(focused, 1, METRICS));
      // The desktop left keeps its centred camera, not the stretched band.
      const first = useInfinityStore.getState().desktops.find((entry) => entry.id === firstId)!;
      expect(first.camera).toEqual(firstCamera);
    } finally {
      await screen.unmount();
    }
  });

  it("turns off for a free pan (Space drag, the minimap, fit all), and not in full screen", async () => {
    seedDesktop(5);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await expect
        .poll(() => document.querySelectorAll("[data-infinity-pane]").length)
        .toBeGreaterThan(2);
      viewport().focus();
      key(viewport(), { key: " ", code: "Space" });
      const overlay = document.querySelector<HTMLElement>("[data-infinity-pan-overlay]");
      await expect.poll(() => document.querySelector("[data-infinity-pan-overlay]")).not.toBeNull();
      pointer(document.querySelector("[data-infinity-pan-overlay]") ?? overlay!, "pointerdown", {
        button: 0,
        buttons: 1,
        clientX: 300,
        clientY: 300,
      });
      pointer(window, "pointerup", { button: 0, clientX: 300, clientY: 300 });
      document.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
      expect(useInfinityStore.getState().centered).toBe(false);
      // The minimap (shown once the view is zoomed out).
      useInfinityStore.getState().setCentered(true);
      useInfinityStore
        .getState()
        .setDesktopCamera(activeDesktop().id, { ...activeCamera(), zoom: 0.5 });
      await expect
        .poll(() => page.getByRole("group", { name: "Desktop map" }).query())
        .not.toBeNull();
      const map = await page.getByRole("group", { name: "Desktop map" }).element();
      pointer(map, "pointerdown", {
        button: 0,
        buttons: 1,
        clientX: map.getBoundingClientRect().left + 4,
        clientY: map.getBoundingClientRect().top + 4,
      });
      expect(useInfinityStore.getState().centered).toBe(false);
      // Fit all.
      useInfinityStore.getState().setCentered(true);
      key(viewport(), { key: "!", code: "Digit1", shiftKey: true });
      expect(useInfinityStore.getState().centered).toBe(false);
      // Full screen: L is the chat's.
      useInfinityStore.getState().setCentered(true);
      key(viewport(), { key: "f", code: "KeyF" });
      await expect.poll(() => document.querySelector("[data-infinity-full-screen]")).not.toBeNull();
      key(document.body, { key: "l", code: "KeyL" });
      expect(useInfinityStore.getState().centered).toBe(true);
    } finally {
      await screen.unmount();
    }
  });

  it("switches desktops with a three-finger swipe from the desktop app, never from full screen", async () => {
    let swipeListener: ((direction: "left" | "right") => void) | null = null;
    const bridge = {
      browser: {},
      onWindowSwipe: (listener: (direction: "left" | "right") => void) => {
        swipeListener = listener;
        return () => {
          swipeListener = null;
        };
      },
    };
    vi.stubGlobal("desktopBridge", bridge);
    const firstId = seedDesktop(1);
    const secondId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().addThreadPane(THREADS[1]!, secondId);
    useInfinityStore.getState().setActiveDesktop(firstId);
    const screen = await mount();
    try {
      await panesShown(1);
      await expect.poll(() => swipeListener).not.toBeNull();
      swipeListener!("right");
      await expect.poll(() => useInfinityStore.getState().activeDesktopId).toBe(secondId);
      // No desktop further right.
      swipeListener!("right");
      expect(useInfinityStore.getState().activeDesktopId).toBe(secondId);
      viewport().focus();
      key(viewport(), { key: "f", code: "KeyF" });
      await expect.poll(() => document.querySelector("[data-infinity-full-screen]")).not.toBeNull();
      swipeListener!("left");
      expect(useInfinityStore.getState().activeDesktopId).toBe(secondId);
      key(document.body, { key: "f", code: "KeyF" });
      await expect.poll(() => document.querySelector("[data-infinity-full-screen]")).toBeNull();
      swipeListener!("left");
      await expect.poll(() => useInfinityStore.getState().activeDesktopId).toBe(firstId);
    } finally {
      await screen.unmount();
      vi.unstubAllGlobals();
    }
  });
});

/** Motion on (this file mocks Reduce Motion on by default). */
function motionOn() {
  vi.mocked(window.matchMedia).mockImplementation(
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        onchange: null,
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
}

describe("InfinityCanvas motion", () => {
  it("discards the outgoing layer when a switch reverses before the next render", async () => {
    const first = seedDesktop(2);
    const store = useInfinityStore.getState();
    const second = store.addDesktop();
    store.addThreadPane(THREADS[2]!, second);
    store.setActiveDesktop(first);
    const screen = await mount();
    try {
      await panesShown(2);
      motionOn();
      store.setActiveDesktop(second);
      store.setActiveDesktop(first);
      await new Promise(requestAnimationFrame);
      expect(activeDesktop().id).toBe(first);
      expect(document.querySelector("[data-infinity-desktop-snapshot]")).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it("slides desktops full width on a spring, the old one leaving as the new one enters", async () => {
    seedDesktop(2);
    const secondId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().addThreadPane(THREADS[2]!, secondId);
    useInfinityStore.getState().setActiveDesktop(useInfinityStore.getState().desktops[0]!.id);
    const screen = await mount();
    try {
      await panesShown(2);
      motionOn();
      const scroller = page.getByTestId(`transcript-${THREADS[0]}`).element();
      scroller.setAttribute("data-chat-scroll-container", "true");
      scroller.scrollTop = 570;
      useInfinityStore.getState().setActiveDesktop(secondId);
      // Mid-flight: a still copy of the old desktop leaves left, the new one enters from the right.
      const snapshot = await vi.waitFor(() => {
        const element = document.querySelector<HTMLElement>("[data-infinity-desktop-snapshot]");
        expect(element).not.toBeNull();
        return element!;
      });
      expect(snapshot.querySelector("[data-chat-scroll-container]")?.scrollTop).toBe(570);
      // Nothing finds the copy as a pane.
      expect(snapshot.querySelector("[data-infinity-pane], [data-testid]")).toBeNull();
      await vi.waitFor(() => {
        const leaving = Number(/translateX\((-?[\d.]+)px\)/.exec(snapshot.style.transform)?.[1]);
        expect(leaving).toBeLessThan(-1);
        expect(leaving).toBeGreaterThan(-WIDTH);
      });
      expect(snapshot.style.opacity).toBe("");
      await expect.element(page.getByTestId(`chat-${THREADS[2]}`)).toBeInTheDocument();
      expect(snapshot.isConnected).toBe(true);
      // It lands: the copy goes, the new desktop rests in place.
      await expect
        .poll(() => document.querySelector("[data-infinity-desktop-snapshot]"), { timeout: 3000 })
        .toBeNull();
      const layer = world().parentElement!;
      expect(layer.style.transform).toBe("");
    } finally {
      await screen.unmount();
    }
  });

  it("springs a dropped pane from where it was let go into its cell", async () => {
    seedDesktop(3, { x: 8, y: 8, zoom: 1 });
    const screen = await mount();
    try {
      await panesShown(3);
      motionOn();
      const handle = paneElement(0).querySelector<HTMLElement>('[title="Move pane"]')!;
      const start = handle.getBoundingClientRect();
      const x = start.left + start.width / 2;
      const y = start.top + start.height / 2;
      handle.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          buttons: 1,
          pointerId: 1,
          clientX: x,
          clientY: y,
        }),
      );
      for (const step of [100, 400, 650]) {
        window.dispatchEvent(
          new PointerEvent("pointermove", {
            pointerId: 1,
            buttons: 1,
            clientX: x,
            clientY: y + step,
          }),
        );
      }
      window.dispatchEvent(
        new PointerEvent("pointerup", { pointerId: 1, clientX: x, clientY: y + 650 }),
      );
      await expect.poll(() => activeDesktop().panes[0]).toMatchObject({ col: 0, row: 1 });
      // Let go 650px down, the cell is 780px down: it starts above its cell and springs in.
      const element = document.querySelector<HTMLElement>(
        `[data-infinity-pane="${activeDesktop().panes[0]!.id}"]`,
      )!;
      const offset = Number(
        /translate\(-?[\d.]+px, (-?[\d.]+)px\)/.exec(element.style.transform)?.[1],
      );
      expect(offset).toBeLessThan(0);
      await expect.poll(() => element.style.transform, { timeout: 3000 }).toBe("");
    } finally {
      await screen.unmount();
    }
  });
});

describe("InfinityCanvas panes and dock (polish)", () => {
  it("names each pane with its project, title and the sidebar's status, a draft as New chat", async () => {
    seedDesktop(5, centreInfinityCamera({ col: 0, row: 0 }, 0.5, METRICS));
    useStore.setState({
      projects: [
        {
          id: "project-1",
          kind: "project",
          name: "synara",
          cwd: "/tmp/synara",
          folderName: "synara",
        },
      ],
    } as never);
    seedSummaries({ [THREADS[4]!]: { hasPendingApprovals: true } });
    const screen = await mount();
    try {
      await panesShown(5);
      // Live: the status beside the title, a title for an empty chat, actions behind "…".
      const header = paneElement(0).querySelector("header")!;
      expect(header.dataset.emptyTitle).toBe("New chat");
      expect(header.hasAttribute("data-collapse-actions")).toBe(true);
      // A static copy (beyond the live budget): project / title, then the status pill.
      const staticPane = paneElement(4).querySelector("[data-infinity-static-pane] header")!;
      await expect.poll(() => staticPane.textContent).toContain("synara");
      expect(staticPane.textContent).toContain(`Chat ${THREADS[4]}`);
      expect(
        staticPane.querySelector('[data-infinity-pane-status="Pending Approval"]')?.textContent,
      ).toBe("Pending Approval");
    } finally {
      await screen.unmount();
    }
  });

  it("opens a linked thread on the canvas: its pane if it has one, else a new pane beside", async () => {
    const firstId = seedDesktop(2);
    const secondId = useInfinityStore.getState().addDesktop();
    useInfinityStore.getState().addThreadPane(THREADS[3]!, secondId);
    useInfinityStore.getState().setActiveDesktop(firstId);
    const screen = await mount();
    try {
      await panesShown(2);
      fixture.linkTarget = THREADS[5]!;
      // Re-render the chats so the stand-in shows the link.
      useInfinityStore.getState().setFocusedPane(firstId, activeDesktop().panes[1]!.id);
      await page.getByRole("button", { name: "Open linked thread" }).first().click();
      await expect.poll(() => activeDesktop().panes.length).toBe(3);
      expect(focusedPane()?.threadId).toBe(THREADS[5]);
      expect(fixture.navigate).not.toHaveBeenCalled();
      // The add is undoable.
      viewport().focus();
      modKey("z");
      await expect.poll(() => activeDesktop().panes.length).toBe(2);
      // A thread already on another desktop: that desktop, that pane.
      fixture.linkTarget = THREADS[3]!;
      useInfinityStore.getState().setFocusedPane(firstId, activeDesktop().panes[0]!.id);
      await page.getByRole("button", { name: "Open linked thread" }).first().click();
      await expect.poll(() => useInfinityStore.getState().activeDesktopId).toBe(secondId);
      expect(focusedPane()?.threadId).toBe(THREADS[3]);
    } finally {
      await screen.unmount();
    }
  });

  it("toggles the focused pane's inspector and Centered mode from the dock", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      const dock = page.getByRole("toolbar", { name: "Infinity tools" });
      await dock.getByRole("button", { name: "Open right sidebar" }).click();
      await expect.poll(inspectorOpen).toBe(true);
      await dock.getByRole("button", { name: "Close right sidebar" }).click();
      await expect.poll(inspectorOpen).toBe(false);
      await dock.getByRole("button", { name: "Centered" }).click();
      expect(useInfinityStore.getState().centered).toBe(true);
      // The top bar holds the desktops only: no canvas actions there.
      const header = await page.getByTestId("route-header").element();
      expect(header.querySelector("button[aria-label='Centered']")).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it("sends the dock's field through the focused pane's composer, naming that chat", async () => {
    const desktopId = seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      useInfinityStore.getState().setFocusedPane(desktopId, activeDesktop().panes[1]!.id);
      const field = page.getByRole("textbox", { name: /^Reply in / });
      await expect.element(field).toBeVisible();
      await field.fill("ship it");
      // Send shows once there is text.
      await page.getByRole("button", { name: "Send message" }).click();
      await expect
        .poll(
          () => useComposerActionRequestStore.getState().requestsByThreadId[THREADS[1]!]?.action,
        )
        .toEqual({ kind: "send", text: "ship it" });
      await expect.element(field).toHaveValue("");
      // Esc leaves the field for the canvas.
      await field.click();
      key(field.element(), { key: "Escape", code: "Escape" });
      await expect.poll(() => document.activeElement).toBe(viewport());
    } finally {
      await screen.unmount();
    }
  });

  it("brings an off-screen pane into view when the dock sends to it", async () => {
    const desktopId = seedDesktop(5);
    const screen = await mount();
    try {
      await expect
        .poll(() => viewport().querySelectorAll("[data-infinity-pane]").length)
        .toBeGreaterThan(0);
      const last = activeDesktop().panes[4]!;
      // Focused but out of view: its chat is not mounted to take the message.
      useInfinityStore.getState().setFocusedPane(desktopId, last.id);
      useInfinityStore.getState().setDesktopCamera(desktopId, { x: 0, y: 0, zoom: 1 });
      await expect.poll(() => infinityCellVisibleShare(activeCamera(), METRICS, last)).toBe(0);
      const field = page.getByRole("textbox", { name: /^Reply in / });
      await field.fill("hello");
      key(field.element(), { key: "Enter", code: "Enter" });
      const pending = () =>
        useComposerActionRequestStore.getState().requestsByThreadId[last.threadId];
      const first = pending()!;
      expect(first.action).toEqual({ kind: "send", text: "hello" });
      await field.fill("second");
      key(field.element(), { key: "Enter", code: "Enter" });
      expect(pending()).toBe(first);
      await expect.element(field).toHaveValue("second");
      expect(takeComposerActionRequest(first, first.paneScopeId)).toBe(true);
      key(field.element(), { key: "Enter", code: "Enter" });
      expect(pending()?.action).toEqual({ kind: "send", text: "second" });
      await expect.element(field).toHaveValue("");
      await expect
        .poll(() => infinityCellVisibleShare(activeCamera(), METRICS, last))
        .toBeGreaterThan(0);
    } finally {
      await screen.unmount();
    }
  });

  it.each(["desktop", "close", "unmount"])(
    "saves unclaimed dock text as a draft on %s",
    async (exit) => {
      const id = seedDesktop(1);
      const pane = focusedPane()!;
      const screen = await mount();
      try {
        await panesShown(1);
        const field = page.getByRole("textbox", { name: /^Reply in / });
        await field.fill("unsent");
        key(field.element(), { key: "Enter", code: "Enter" });
        expect(
          useComposerActionRequestStore.getState().requestsByThreadId[pane.threadId],
        ).toBeDefined();
        if (exit === "desktop") useInfinityStore.getState().addDesktop();
        if (exit === "close") useInfinityStore.getState().removePane(id, pane.id);
        if (exit !== "unmount")
          await expect
            .poll(() => useComposerActionRequestStore.getState().requestsByThreadId[pane.threadId])
            .toBeUndefined();
      } finally {
        await screen.unmount();
      }
      expect(
        useComposerActionRequestStore.getState().requestsByThreadId[pane.threadId],
      ).toBeUndefined();
      expect(useComposerDraftStore.getState().draftsByThreadId[pane.threadId]?.prompt).toBe(
        "unsent",
      );
    },
  );

  it("starts a new chat from an empty desktop's dock field, with that first message", async () => {
    fixture.newThread.mockResolvedValue(THREADS[6]!);
    vi.mocked(ensureHomeChatProject).mockResolvedValue("project-1" as ProjectId);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId("empty-landing-heading")).toBeVisible();
      const field = page.getByRole("textbox", { name: "Start a new chat…" });
      await field.fill("plan the release");
      key(field.element(), { key: "Enter", code: "Enter" });
      await expect
        .poll(() => activeDesktop().panes.map((pane) => pane.threadId))
        .toEqual([THREADS[6]]);
      await expect
        .poll(
          () => useComposerActionRequestStore.getState().requestsByThreadId[THREADS[6]!]?.action,
        )
        .toEqual({ kind: "send", text: "plan the release" });
      // Sent, not typed: the caret is not sent to its composer.
      expect(focusRequests(THREADS[6]!)).toBe(0);
    } finally {
      await screen.unmount();
    }
  });

  it("dots a desktop chip in its most pressing status's colour: done, working, a question, an approval", async () => {
    seedDesktop(2);
    const done = {
      latestTurn: { turnId: "turn-1", completedAt: "2026-01-01T00:00:00.000Z" },
    };
    seedSummaries({ [THREADS[0]!]: done });
    const screen = await mount();
    try {
      await panesShown(2);
      const chip = page.getByRole("button", { name: /^Desktop 1, 2 panes$/ });
      const dot = () => chip.element().querySelector<HTMLElement>("[data-infinity-desktop-status]");
      const shows = async (status: string, colorClass: string) => {
        await expect.poll(() => dot()?.dataset.infinityDesktopStatus).toBe(status);
        expect(dot()!.classList.contains(colorClass)).toBe(true);
      };
      await shows("Completed", "bg-emerald-500");
      seedSummaries({ [THREADS[0]!]: done, [THREADS[1]!]: { hasLiveTailWork: true } });
      await shows("Working", "bg-sky-500");
      seedSummaries({
        [THREADS[0]!]: { hasPendingUserInput: true },
        [THREADS[1]!]: { hasLiveTailWork: true },
      });
      await shows("Awaiting Input", "bg-indigo-500");
      seedSummaries({
        [THREADS[0]!]: { hasPendingUserInput: true },
        [THREADS[1]!]: { hasPendingApprovals: true },
      });
      await shows("Pending Approval", "bg-amber-500");
    } finally {
      await screen.unmount();
    }
  });

  it("borders a pane in its status's colour, stronger when selected, and leaves its text alone", async () => {
    seedDesktop(3);
    const screen = await mount();
    try {
      await panesShown(3);
      const plainText = getComputedStyle(
        paneElement(1).querySelector("[data-infinity-static-pane], header")!,
      ).color;
      const accent = getComputedStyle(paneElement(0)).borderTopColor;
      seedSummaries({
        [THREADS[0]!]: { hasLiveTailWork: true },
        [THREADS[1]!]: { hasPendingUserInput: true },
      });
      await expect
        .poll(() => paneElement(1).hasAttribute("data-infinity-status-border"))
        .toBe(true);
      expect(paneElement(0).classList.contains("text-sky-600")).toBe(true);
      expect(paneElement(1).classList.contains("text-indigo-600")).toBe(true);
      expect(paneElement(2).hasAttribute("data-infinity-status-border")).toBe(false);
      // Selected: the status's full colour, in place of the accent.
      await expect
        .poll(() => getComputedStyle(paneElement(0)).borderTopColor)
        .toBe(getComputedStyle(paneElement(0)).color);
      expect(getComputedStyle(paneElement(0)).borderTopColor).not.toBe(accent);
      const other = getComputedStyle(paneElement(1));
      expect(other.borderTopColor).not.toBe(other.color);
      expect(other.borderTopColor).not.toBe(getComputedStyle(paneElement(2)).borderTopColor);
      expect(
        getComputedStyle(paneElement(1).querySelector("[data-infinity-static-pane], header")!)
          .color,
      ).toBe(plainText);
    } finally {
      await screen.unmount();
    }
  });

  it("keeps the dock centred at the bottom, the minimap in the corner beside it, both gone in full screen", async () => {
    seedDesktop(5);
    const screen = await mount();
    try {
      const map = await vi.waitFor(() => {
        const element = document.querySelector<HTMLElement>("[data-infinity-minimap]");
        expect(element).not.toBeNull();
        return element!;
      });
      const dock = document.querySelector<HTMLElement>("[data-infinity-dock] [role=toolbar]")!;
      const corner = document.querySelector<HTMLElement>("[data-infinity-corner]")!;
      const mapBox = map.getBoundingClientRect();
      const dockBox = dock.getBoundingClientRect();
      const area = viewport().getBoundingClientRect();
      expect(dockBox.left + dockBox.width / 2).toBeCloseTo(area.left + area.width / 2, 0);
      expect(dockBox.bottom).toBeCloseTo(area.bottom - 10, 0);
      // Wide enough for both on one row: the map in the corner, clear of the dock.
      expect(corner.hasAttribute("data-above-dock")).toBe(false);
      expect(mapBox.right).toBeCloseTo(area.right - 8, 0);
      expect(mapBox.left).toBeGreaterThan(dockBox.right);
      // The fit area stops above the dock: a pane fitted there keeps its composer clear.
      expect(METRICS.fit.top + METRICS.fit.height).toBeLessThanOrEqual(
        dockBox.top - area.top + 0.5,
      );
      viewport().focus();
      key(viewport(), { key: "f", code: "KeyF" });
      await expect
        .poll(() => document.querySelector("[data-infinity-dock]")?.getAttribute("aria-hidden"))
        .toBe("true");
      // The minimap's corner leaves (or is hidden) with it.
      const after = document.querySelector("[data-infinity-corner]");
      expect(after === null || after.getAttribute("aria-hidden") === "true").toBe(true);
    } finally {
      await screen.unmount();
    }
  });

  it("lifts the minimap above the dock in a canvas too narrow for both", async () => {
    seedDesktop(5);
    const screen = await mount({ width: 800 });
    try {
      const corner = await vi.waitFor(() => {
        const element = document.querySelector<HTMLElement>("[data-infinity-corner]");
        expect(element).not.toBeNull();
        return element!;
      });
      expect(corner.hasAttribute("data-above-dock")).toBe(true);
      const dock = document
        .querySelector<HTMLElement>("[data-infinity-dock] [role=toolbar]")!
        .getBoundingClientRect();
      expect(corner.getBoundingClientRect().bottom).toBeLessThanOrEqual(dock.top);
    } finally {
      await screen.unmount();
    }
  });
  it("keeps an up/down scroll over the focused chat its own even when its first delta leans sideways", async () => {
    seedDesktop(3);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(3);
      const transcript = await page.getByTestId(`transcript-${THREADS[0]}`).element();
      // Too short to tell, then clearly vertical: the chat scrolls, no pane swipe.
      expect(wheel(transcript, { deltaX: 2, deltaY: 1 }).defaultPrevented).toBe(false);
      for (let step = 0; step < 6; step += 1) {
        expect((await swipeStep(transcript, { deltaX: 1, deltaY: 12 }, 16)).defaultPrevented).toBe(
          false,
        );
      }
      await swipeEnds();
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
    } finally {
      await screen.unmount();
    }
  });
});

describe("InfinityCanvas overlapping interactions", () => {
  it("removes the previous desktop even when its replacement has the same index", async () => {
    const first = seedDesktop(2);
    const store = useInfinityStore.getState();
    const next = store.addDesktop();
    store.addThreadPane(THREADS[2]!, next);
    store.setActiveDesktop(first);
    const screen = await mount();
    try {
      await panesShown(2);
      store.deleteDesktop(first);
      await panesShown(1);
      expect(activeDesktop().id).toBe(next);
      expect(document.querySelector("[data-infinity-desktop-snapshot]")).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it("keeps a released swipe on its own desktop when the pager takes over", async () => {
    const first = seedDesktop(2);
    const store = useInfinityStore.getState();
    const next = store.addDesktop();
    store.addThreadPane(THREADS[2]!, next);
    store.addThreadPane(THREADS[3]!, next);
    store.setFocusedPane(next, activeDesktop().panes[0]!.id);
    store.setActiveDesktop(first);
    store.setCentered(true);
    const screen = await mount();
    try {
      await panesShown(2);
      for (let i = 0; i < 8; i++) wheel(viewport(), { deltaX: 20 });
      store.setActiveDesktop(next);
      await swipeEnds();
      expect(focusedPane()?.threadId).toBe(THREADS[2]);
      expect(activeCamera()).toEqual(centredOn(0));
    } finally {
      await screen.unmount();
    }
  });

  it("does not commit a wheel preview over a running keyboard glide", async () => {
    seedDesktop(3);
    const screen = await mount();
    try {
      await panesShown(3);
      motionOn();
      wheel(viewport(), { deltaY: 60 });
      key(viewport(), { key: "ArrowRight", code: "ArrowRight" });
      await expect.poll(activeCamera, { timeout: 2000 }).toEqual(centredOn(1));
    } finally {
      await screen.unmount();
    }
  });

  it("releases a resize on lost capture and ignores later pointer moves", async () => {
    seedDesktop(2);
    const screen = await mount();
    try {
      await panesShown(2);
      const handle = document.querySelector<HTMLElement>("[data-infinity-pane-resize]")!;
      pointer(handle, "pointerdown", { clientX: 500, button: 0 });
      pointer(handle, "pointermove", { clientX: 560 });
      pointer(handle, "lostpointercapture", { clientX: 560 });
      pointer(handle, "pointermove", { clientX: 610 });
      expect(paneElement(0).getBoundingClientRect().width).toBeCloseTo(
        useInfinityStore.getState().paneWidth,
        0,
      );
      expect(handle.hasAttribute("data-active")).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("keeps full screen stationary when a pending swipe ends", async () => {
    seedDesktop(3);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(3);
      for (let i = 0; i < 8; i++) wheel(viewport(), { deltaX: 20 });
      paneElement(0).querySelector<HTMLButtonElement>('button[aria-label="Full screen"]')!.click();
      await swipeEnds();
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
      expect(paneElement(0).getBoundingClientRect().left).toBeCloseTo(
        viewport().getBoundingClientRect().left,
        0,
      );
    } finally {
      await screen.unmount();
    }
  });
});

describe("InfinityCanvas handoffs", () => {
  it("takes over a running glide from its displayed position without a jump", async () => {
    seedDesktop(3);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(3);
      motionOn();
      key(viewport(), { key: "ArrowRight", code: "ArrowRight" });
      const before = shownCamera();
      wheel(viewport(), { deltaX: 8 });
      expect(shownCamera().x).toBeCloseTo(before.x - 8, 0);
      await expect.poll(activeCamera, { timeout: 2000 }).toEqual(centredOn(1));
    } finally {
      await screen.unmount();
    }
  });

  it("does not restore full screen when returning to a desktop", async () => {
    const first = seedDesktop(2);
    const store = useInfinityStore.getState();
    const screen = await mount();
    try {
      await panesShown(2);
      key(viewport(), { key: "f", code: "KeyF" });
      await expect.poll(() => paneElement(1).inert).toBe(true);
      store.addDesktop();
      await panesShown(0);
      store.setActiveDesktop(first);
      await panesShown(2);
      expect(document.querySelector("[data-infinity-full-screen]")).toBeNull();
      expect(paneElement(1).inert).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("leaves a failed first message in the dock for retry and skips IME Enter", async () => {
    vi.mocked(ensureHomeChatProject).mockResolvedValue("project-1" as ProjectId);
    fixture.newThread.mockRejectedValue(new Error("unavailable"));
    const screen = await mount();
    try {
      const field = page.getByRole("textbox", { name: "Start a new chat…" });
      await field.fill("keep this");
      key(field.element(), { key: "Enter", keyCode: 229 });
      expect((field.element() as HTMLInputElement).disabled).toBe(false);
      expect(fixture.newThread).not.toHaveBeenCalled();
      key(field.element(), { key: "Enter" });
      await expect.poll(() => fixture.newThread.mock.calls.length).toBe(1);
      await expect.element(field).toBeEnabled();
      await expect.element(field).toHaveValue("keep this");
    } finally {
      await screen.unmount();
    }
  });

  it("stops a pan on desktop switch before further pointer events can move the new desktop", async () => {
    seedDesktop(1);
    const screen = await mount();
    try {
      await panesShown(1);
      pointer(viewport(), "pointerdown", { button: 1, clientX: 200 });
      pointer(window, "pointermove", { clientX: 240 });
      useInfinityStore.getState().addDesktop();
      await panesShown(0);
      const before = shownCamera();
      pointer(window, "pointermove", { clientX: 320 });
      pointer(window, "pointerup", { clientX: 320 });
      expect(shownCamera()).toEqual(before);
      expect(viewport().dataset.gesture).toBeUndefined();
    } finally {
      await screen.unmount();
    }
  });

  it("keeps a centered pane above the dock after reducing window height", async () => {
    seedDesktop(2);
    useInfinityStore.getState().setCentered(true);
    const screen = await mount();
    try {
      await panesShown(2);
      const frame = page.getByTestId("canvas-frame").element() as HTMLElement;
      frame.style.height = "700px";
      const dock = document.querySelector<HTMLElement>("[data-infinity-dock] [role=toolbar]")!;
      await expect.poll(() => viewport().clientHeight).toBeLessThan(HEIGHT);
      await expect
        .poll(
          () => paneElement(0).getBoundingClientRect().bottom <= dock.getBoundingClientRect().top,
        )
        .toBe(true);
      expect(paneElement(0).getBoundingClientRect().top).toBeGreaterThanOrEqual(
        viewport().getBoundingClientRect().top,
      );
    } finally {
      await screen.unmount();
    }
  });
});

const placeholders = () => document.querySelectorAll("[data-infinity-drop]").length;
const marquee = () => document.querySelector<HTMLElement>("[data-infinity-marquee]");

describe("InfinityCanvas several panes at once", () => {
  /** Three panes in a row and room below them, at half size. */
  const ROW_VIEW: InfinityCamera = { x: 8, y: 8, zoom: 0.5 };

  /** The panes (by index) wearing the selected border. */
  const marked = () =>
    activeDesktop().panes.flatMap((_, index) =>
      paneElement(index).dataset.splitPaneFocused === "true" ? [index] : [],
    );
  const cells = () => activeDesktop().panes.map((pane) => [pane.col, pane.row]);
  const select = (...indexes: number[]) => {
    for (const index of indexes) {
      pointer(header(index), "pointerdown", { button: 0, buttons: 1, shiftKey: true });
      pointer(window, "pointerup", {});
    }
  };
  const header = (index: number) => paneElement(index).querySelector("header")!;
  const empty = () => viewport().firstElementChild!;

  /** Presses on `target` and moves by each step; the pointer stays down. */
  function dragFrom(target: Element, steps: readonly (readonly [number, number])[], init = {}) {
    const box = target.getBoundingClientRect();
    const at = { clientX: box.left + 60, clientY: box.top + 10 };
    pointer(target, "pointerdown", { button: 0, buttons: 1, ...at, ...init });
    for (const [dx, dy] of steps) {
      pointer(window, "pointermove", {
        buttons: 1,
        clientX: at.clientX + dx,
        clientY: at.clientY + dy,
      });
    }
  }

  /** Shift+drags on the empty canvas between two points of the viewport. */
  function drawMarquee(from: readonly [number, number], to: readonly [number, number], init = {}) {
    const box = viewport().getBoundingClientRect();
    pointer(empty(), "pointerdown", {
      button: 0,
      buttons: 1,
      shiftKey: true,
      clientX: box.left + from[0],
      clientY: box.top + from[1],
      ...init,
    });
    pointer(window, "pointermove", {
      buttons: 1,
      clientX: box.left + to[0],
      clientY: box.top + to[1],
    });
  }

  it("Shift+click on a header adds a pane to the focused one, without moving focus or the view", async () => {
    seedDesktop(3, ROW_VIEW);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[2]}`)).toBeInTheDocument();
      expect(marked()).toEqual([0]);
      await userEvent.click(header(2).querySelector("span.flex-1")!, { modifiers: ["Shift"] });
      await expect.poll(marked).toEqual([0, 2]);
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
      expect(activeCamera()).toEqual(ROW_VIEW);
      await userEvent.click(header(2).querySelector("span.flex-1")!, { modifiers: ["Shift"] });
      await expect.poll(marked).toEqual([0]);
      // Inside a live chat it is the chat's: the press goes through and selects one pane.
      const press = new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        shiftKey: true,
      });
      (await page.getByTestId(`transcript-${THREADS[1]}`).element()).dispatchEvent(press);
      expect(press.defaultPrevented).toBe(false);
      await expect.poll(marked).toEqual([1]);
    } finally {
      await screen.unmount();
    }
  });

  it("Shift+click takes a static pane from anywhere on it, leaving it static", async () => {
    seedDesktop(6, { x: 8, y: 8, zoom: 0.4 });
    const screen = await mount();
    try {
      await panesShown(6);
      await expect
        .poll(() => document.querySelectorAll("[data-infinity-static-pane]").length)
        .toBe(2);
      const index = activeDesktop().panes.findIndex((_, at) =>
        paneElement(at).querySelector("[data-infinity-static-pane]"),
      );
      await userEvent.click(paneElement(index).querySelector("[data-composer-tray]")!, {
        modifiers: ["Shift"],
      });
      await expect.poll(marked).toEqual([0, index]);
      expect(paneElement(index).querySelector("[data-infinity-static-pane]")).not.toBeNull();
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
    } finally {
      await screen.unmount();
    }
  });

  it("clears on Esc first, a press on the canvas, another pane and another desktop", async () => {
    const first = seedDesktop(3, ROW_VIEW);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[2]}`)).toBeInTheDocument();
      select(1);
      await expect.poll(marked).toEqual([0, 1]);
      key(viewport(), { key: "Escape" });
      await expect.poll(marked).toEqual([0]);
      select(1);
      pointer(empty(), "pointerdown", { button: 0, buttons: 1 });
      await expect.poll(marked).toEqual([0]);
      select(1);
      pointer(header(2), "pointerdown", { button: 0, buttons: 1 });
      pointer(window, "pointerup", {});
      await expect.poll(marked).toEqual([2]);
      select(1);
      await expect.poll(marked).toEqual([1, 2]);
      useInfinityStore.getState().addDesktop();
      useInfinityStore.getState().setActiveDesktop(first);
      await expect.poll(marked).toEqual([2]);
    } finally {
      await screen.unmount();
    }
  });

  it("Shift+drag on the empty canvas selects the panes the marquee touches; Esc puts it back", async () => {
    seedDesktop(3, ROW_VIEW);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[2]}`)).toBeInTheDocument();
      // From below the row up into panes 2 and 3 (a column is 229.5px wide at half size).
      drawMarquee([600, 600], [300, 300]);
      await expect.poll(marked).toEqual([0, 1, 2]);
      const box = marquee()!.getBoundingClientRect();
      const view = viewport().getBoundingClientRect();
      expect(box.left - view.left).toBeCloseTo(300, 0);
      expect(box.top - view.top).toBeCloseTo(300, 0);
      expect(box.width).toBeCloseTo(300, 0);
      // The focus joins the panes picked only when the marquee is let go.
      expect(focusedPane()?.threadId).toBe(THREADS[0]);
      pointer(window, "pointerup", {});
      expect(marquee()).toBeNull();
      await expect.poll(marked).toEqual([1, 2]);
      expect(focusedPane()?.threadId).toBe(THREADS[1]);
      // A second one adds to them, and Esc takes that back.
      drawMarquee([20, 600], [60, 300]);
      await expect.poll(marked).toEqual([0, 1, 2]);
      key(viewport(), { key: "Escape" });
      expect(marquee()).toBeNull();
      await expect.poll(marked).toEqual([1, 2]);
      // One pane is simply the focused pane.
      key(viewport(), { key: "Escape" });
      await expect.poll(marked).toEqual([1]);
      drawMarquee([20, 600], [60, 300]);
      pointer(window, "pointerup", {});
      await expect.poll(marked).toEqual([0]);
      expect(useInfinitySelectionStore.getState().paneIds.size).toBe(0);
    } finally {
      await screen.unmount();
    }
  });

  it("drags the selected panes together, keeping their shape, and ⌘Z moves them all back", async () => {
    seedDesktop(3, ROW_VIEW);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[2]}`)).toBeInTheDocument();
      select(1);
      await expect.poll(marked).toEqual([0, 1]);
      // A row down (390px at half size), from the pane that has no focus.
      dragFrom(header(1), [
        [0, 100],
        [0, 380],
      ]);
      expect(paneElement(0).style.transform).toBe("translate(0px, 760px)");
      expect(paneElement(1).style.transform).toBe(paneElement(0).style.transform);
      expect(paneElement(2).style.transform).toBe("");
      await expect.poll(placeholders).toBe(2);
      pointer(window, "pointerup", {});
      await expect.poll(cells).toEqual([
        [0, 1],
        [1, 1],
        [2, 0],
      ]);
      await expect.poll(placeholders).toBe(0);
      expect(paneElement(0).style.transform).toBe("");
      expect(marked()).toEqual([0, 1]);
      // Up and right puts pane 2 on pane 3: the pair goes where both fit, side by side.
      dragFrom(header(0), [
        [100, -100],
        [230, -390],
      ]);
      pointer(window, "pointerup", {});
      await expect.poll(() => cells()[0]).not.toEqual([0, 1]);
      const [one, two, three] = cells() as [number[], number[], number[]];
      expect(two).toEqual([one[0]! + 1, one[1]]);
      expect([one, two]).not.toContainEqual(three);
      useInfinityStore.getState().undo();
      expect(cells().slice(0, 2)).toEqual([
        [0, 1],
        [1, 1],
      ]);
      key(viewport(), { key: "z", code: "KeyZ", metaKey: isMac, ctrlKey: !isMac });
      await expect.poll(cells).toEqual([
        [0, 0],
        [1, 0],
        [2, 0],
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it("Esc calls a group drag off and keeps the selection; a click leaves one pane selected", async () => {
    seedDesktop(3, ROW_VIEW);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[2]}`)).toBeInTheDocument();
      select(1);
      await expect.poll(marked).toEqual([0, 1]);
      dragFrom(header(0), [[0, 380]]);
      await expect.poll(placeholders).toBe(2);
      key(viewport(), { key: "Escape" });
      await expect.poll(placeholders).toBe(0);
      expect(paneElement(0).style.transform).toBe("");
      expect(paneElement(1).style.transform).toBe("");
      await settle();
      expect(marked()).toEqual([0, 1]);
      expect(cells()[0]).toEqual([0, 0]);
      dragFrom(header(1), []);
      pointer(window, "pointerup", {});
      await expect.poll(marked).toEqual([1]);
      // The same from the move handle, which starts a drag at once.
      select(0);
      await expect.poll(marked).toEqual([0, 1]);
      dragFrom(paneElement(0).querySelector('[title="Move pane"]')!, []);
      pointer(window, "pointerup", {});
      await expect.poll(marked).toEqual([0]);
    } finally {
      await screen.unmount();
    }
  });

  it("drags a single live pane by its chat's header", async () => {
    seedDesktop(3, ROW_VIEW);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[1]}`)).toBeInTheDocument();
      dragFrom(header(1), [[0, 380]]);
      await expect.poll(placeholders).toBe(1);
      pointer(window, "pointerup", {});
      await expect.poll(() => cells()[1]).toEqual([1, 1]);
      expect(cells()[0]).toEqual([0, 0]);
    } finally {
      await screen.unmount();
    }
  });

  it("springs every pane of a dropped group into its cell", async () => {
    seedDesktop(3, ROW_VIEW);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[2]}`)).toBeInTheDocument();
      select(1);
      await expect.poll(marked).toEqual([0, 1]);
      motionOn();
      dragFrom(header(0), [[0, 300]]);
      pointer(window, "pointerup", {});
      await expect.poll(() => cells()[1]).toEqual([1, 1]);
      for (const index of [0, 1]) {
        expect(paneElement(index).style.transform).toMatch(/^translate\(0px, -/);
      }
      for (const index of [0, 1]) {
        await expect.poll(() => paneElement(index).style.transform, { timeout: 3000 }).toBe("");
      }
    } finally {
      await screen.unmount();
    }
  });

  it("renders no chat while panes are selected and dragged together", async () => {
    seedDesktop(3, ROW_VIEW);
    const screen = await mount();
    try {
      await expect.element(page.getByTestId(`chat-${THREADS[2]}`)).toBeInTheDocument();
      await settle();
      fixture.chatRender.mockClear();
      select(1);
      await expect.poll(marked).toEqual([0, 1]);
      drawMarquee([600, 600], [500, 300]);
      await expect.poll(marked).toEqual([0, 1, 2]);
      pointer(window, "pointerup", {});
      dragFrom(header(0), [
        [0, 100],
        [0, 300],
        [0, 380],
      ]);
      await expect.poll(placeholders).toBe(3);
      expect(fixture.chatRender).not.toHaveBeenCalled();
      pointer(window, "pointerup", {});
    } finally {
      await screen.unmount();
    }
  });
});
