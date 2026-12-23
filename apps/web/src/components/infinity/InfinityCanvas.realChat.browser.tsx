import "../../index.css";

import type { ProjectId, ResolvedKeybindingsConfig, ThreadId } from "@synara/contracts";
import {
  EventId,
  MessageId,
  ThreadId as ThreadIdSchema,
  TurnId as TurnIdSchema,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useComposerFocusRequestStore } from "~/composerFocusRequestStore";
import { activeInfinityDesktop, centreInfinityCamera, infinityMetrics } from "~/infinity.logic";
import { useInfinityStore } from "~/infinityStore";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { useRightDockStore } from "~/rightDockStore";
import { useStore } from "~/store";
import {
  makeActivity,
  makeDomainEvent,
  makeProject,
  makeState,
  makeThread,
} from "~/storeTestFixtures";
import type { ChatMessage, SidebarThreadSummary } from "~/types";
import { ToastProvider } from "../ui/toast";
import { InfinityCanvas } from "./InfinityCanvas";
import { resetInfinityRememberedMessages } from "./useInfinityThreads";

const fixture = vi.hoisted(() => ({
  navigate: vi.fn(),
  newThread: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => fixture.navigate,
  useParams: () => null,
  useRouter: () => ({ state: { matches: [] } }),
}));
vi.mock("~/hooks/useDiffRouteSearch", () => ({ useDiffRouteSearch: () => ({}) }));
vi.mock("~/hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({ handleNewThread: fixture.newThread }),
}));
vi.mock("../chat/DockTerminalPane", () => ({ default: () => null }));

const WIDTH = 1385;
const HEIGHT = 852;
const TOP_BAR_HEIGHT = 44;
const METRICS = infinityMetrics(WIDTH, HEIGHT);

const KEYBINDINGS: ResolvedKeybindingsConfig = [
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

function buildRichMessages(prefix: string, count: number): ChatMessage[] {
  const wideCodeLine = `const wideIdentifierForHorizontalScrollTest_${prefix} = { alpha: "0123456789abcdefghijklmnopqrstuvwxyz", beta: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", gamma: "scrolling-wide-code-line-payload" };`;
  const messages: ChatMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    const isUser = i % 2 === 0;
    const baseTime = new Date(Date.UTC(2026, 8, 1, 0, Math.floor(i / 60), i % 60)).toISOString();
    let text: string;
    if (isUser) {
      text = `User question ${i} on ${prefix}: inspect transcript layout and scrolling.`;
    } else if (i === count - 1) {
      text = [
        `### Final Section ${i} (${prefix})`,
        "",
        "```ts",
        wideCodeLine,
        `export function compute${i}(input: number): number { return input * ${i + 1}; }`,
        "```",
        "",
        "| ColumnAlpha | ColumnBeta | ColumnGamma | ColumnDelta | ColumnEpsilon | ColumnZeta | ColumnEta |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        `| value-alpha-${i} | value-beta-long-cell-${i} | value-gamma-long-cell-${i} | value-delta-${i} | value-epsilon-${i} | value-zeta-${i} | value-eta-${i} |`,
      ].join("\n");
    } else {
      text = `Assistant response ${i} in ${prefix}. `.repeat(5 + (i % 3));
    }
    messages.push({
      id: MessageId.makeUnsafe(`${prefix}-msg-${i}`),
      role: isUser ? "user" : "assistant",
      text,
      createdAt: baseTime,
      streaming: false,
    });
  }
  return messages;
}

function seedRichThreads(ids: readonly ThreadId[], messageCount = 40) {
  const project = makeProject({
    id: "project-1" as ProjectId,
    name: "synara",
    folderName: "synara",
    cwd: "/tmp/synara",
  });
  const base = makeState(makeThread({ id: ids[0]! }));
  base.projects = [project];
  base.threadIds = [...ids];
  const summaries: Record<string, SidebarThreadSummary> = {};
  for (const id of ids) {
    const messages = buildRichMessages(id, messageCount);
    const activities = Array.from({ length: 4 }, (_, idx) =>
      makeActivity({
        id: `${id}-act-${idx}`,
        createdAt: new Date(Date.UTC(2026, 8, 1, 0, 50, idx)).toISOString(),
        kind: "tool.completed",
        summary: `Ran check ${idx} in ${id}`,
        tone: "tool",
        payload: {
          itemType: "command_execution",
          command: `bun run check-${idx}`,
          status: "completed",
        },
        turnId: `${id}-turn-0`,
      }),
    );
    const entry = makeState(
      makeThread({
        id,
        title: `Thread ${id}`,
        projectId: project.id,
        messages,
        activities,
      }),
    );
    for (const key of Object.keys(entry) as Array<keyof typeof entry>) {
      if (key.endsWith("ById") || key.endsWith("ByThreadId")) {
        Object.assign(base[key] as Record<string, unknown>, entry[key]);
      }
    }
    summaries[id] = {
      id,
      projectId: project.id,
      title: `Thread ${id}`,
      modelSelection: { provider: "codex", model: "gpt-5-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      session: null,
      latestTurn: null,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:55:00.000Z",
      archivedAt: null,
      snoozedUntil: null,
      branch: null,
      worktreePath: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
      hasLiveTailWork: false,
      latestReplyPreview: `Preview reply for ${id}`,
      latestUserMessageAt: null,
      pendingBackgroundWorkCount: 0,
    } as SidebarThreadSummary;
  }
  base.sidebarThreadSummaryById = summaries;
  useStore.setState(base);
}

function seedMultiDesktopLayout(d1Ids: readonly ThreadId[], d2Ids: readonly ThreadId[], cols = 4) {
  const store = useInfinityStore.getState();
  const d1 = activeInfinityDesktop(store).id;
  for (let i = 0; i < d1Ids.length; i += 1) {
    const res = store.addThreadPane(d1Ids[i]!, d1);
    store.movePane(d1, res.paneId, { col: i % cols, row: Math.floor(i / cols) });
  }
  const d2 = store.addDesktop();
  for (let i = 0; i < d2Ids.length; i += 1) {
    const res = store.addThreadPane(d2Ids[i]!, d2);
    store.movePane(d2, res.paneId, { col: i, row: 0 });
  }
  store.setActiveDesktop(d1);
  const desktop1 = activeInfinityDesktop(useInfinityStore.getState());
  store.setFocusedPane(d1, desktop1.panes[0]!.id);
  store.setDesktopCamera(d1, centreInfinityCamera({ col: 0, row: 0 }, 1, METRICS));
  return { d1, d2 };
}

async function nextFrames(count = 2) {
  for (let i = 0; i < count; i += 1) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
}

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function viewport(): HTMLElement {
  return document.querySelector<HTMLElement>("[data-infinity-viewport]")!;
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

function key(target: EventTarget, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function measureTimelineGeometry(paneEl: Element) {
  const scroller = paneEl.querySelector<HTMLElement>('[data-chat-scroll-container="true"]');
  if (!scroller) return null;
  const rows = [...scroller.querySelectorAll<HTMLElement>("[data-timeline-row-kind]")]
    .map((row) => {
      const rect = row.getBoundingClientRect();
      const container = row.parentElement?.closest<HTMLElement>('[style*="position: absolute"]');
      const styleTop = container ? Number.parseFloat(container.style.top) : Number.NaN;
      return {
        rect,
        offsetWidth: row.offsetWidth,
        offsetHeight: row.offsetHeight,
        styleTop,
      };
    })
    .filter(({ rect }) => rect.height > 0)
    .toSorted((a, b) => a.rect.top - b.rect.top);

  let maxOverlapVisualPx = 0;
  let maxGapLayoutPx = 0;
  for (let i = 1; i < rows.length; i += 1) {
    const prev = rows[i - 1]!;
    const curr = rows[i]!;
    const overlap = prev.rect.bottom - curr.rect.top;
    if (overlap > maxOverlapVisualPx) maxOverlapVisualPx = overlap;
    if (Number.isFinite(prev.styleTop) && Number.isFinite(curr.styleTop)) {
      const layoutGap = curr.styleTop - (prev.styleTop + prev.offsetHeight);
      if (layoutGap > maxGapLayoutPx) maxGapLayoutPx = layoutGap;
    }
  }
  const firstRow = rows[0];
  return {
    distanceFromBottom: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
    maxOverlapVisualPx,
    maxGapLayoutPx,
    firstRowRectWidth: firstRow ? firstRow.rect.width : 0,
    firstRowOffsetWidth: firstRow ? firstRow.offsetWidth : 0,
  };
}

describe("InfinityCanvas with live chats and motion enabled", () => {
  let windowSwipeListeners: Set<(direction: "left" | "right") => void>;

  function resetStores() {
    useStore.setState(useStore.getInitialState(), true);
    useInfinityStore.setState(useInfinityStore.getInitialState(), true);
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
    useComposerFocusRequestStore.setState(useComposerFocusRequestStore.getInitialState(), true);
    useRightDockStore.setState(useRightDockStore.getInitialState(), true);
    resetInfinityRememberedMessages();
  }

  beforeEach(() => {
    resetStores();
    fixture.navigate.mockReset();
    fixture.newThread.mockReset();

    windowSwipeListeners = new Set();
    vi.stubGlobal("desktopBridge", {
      browser: {},
      getWsUrl: () => null,
      setTheme: async () => {},
      onWindowSwipe: (listener: (direction: "left" | "right") => void) => {
        windowSwipeListeners.add(listener);
        return () => windowSwipeListeners.delete(listener);
      },
    });

    vi.spyOn(window, "matchMedia").mockImplementation(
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetStores();
  });

  async function mountInfinity() {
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
            style={{
              position: "relative",
              display: "flex",
              flexDirection: "column",
              width: WIDTH,
              height: HEIGHT + TOP_BAR_HEIGHT,
            }}
          >
            <InfinityCanvas
              header={({ center }) => (
                <div
                  className="@container flex w-full items-center gap-2"
                  style={{ height: TOP_BAR_HEIGHT }}
                >
                  {center}
                </div>
              )}
            />
          </div>
        </ToastProvider>
      </QueryClientProvider>,
    );
  }

  it("drops a finished chat's highlight once its pane is touched", async () => {
    const ids = [threadId("seen-0"), threadId("seen-1")];
    seedRichThreads(ids, 4);
    const finished = ids[1]!;
    const latestTurn = {
      turnId: TurnIdSchema.makeUnsafe("turn-finished"),
      state: "completed" as const,
      requestedAt: "2026-09-01T00:54:00.000Z",
      startedAt: "2026-09-01T00:54:00.000Z",
      completedAt: "2026-09-01T00:55:00.000Z",
      assistantMessageId: null,
    };
    useStore.setState((state) => ({
      threadTurnStateById: {
        ...state.threadTurnStateById,
        [finished]: { ...state.threadTurnStateById?.[finished], latestTurn },
      },
      sidebarThreadSummaryById: {
        ...state.sidebarThreadSummaryById,
        [finished]: { ...state.sidebarThreadSummaryById[finished]!, latestTurn },
      },
    }));
    seedMultiDesktopLayout(ids, [], 2);
    const screen = await mountInfinity();
    try {
      const [first, second] = activeInfinityDesktop(useInfinityStore.getState()).panes;
      const paneOf = (id: string) =>
        document.querySelector<HTMLElement>(`[data-infinity-pane="${id}"]`);
      await expect
        .poll(() => document.querySelectorAll('[data-chat-scroll-container="true"]').length, {
          timeout: 10_000,
        })
        .toBeGreaterThanOrEqual(2);
      await sleep(250);
      const selectedBorder = getComputedStyle(paneOf(first!.id)!).borderTopColor;
      // On screen but not touched: still highlighted, on the pane and on its desktop.
      expect(paneOf(second!.id)!.hasAttribute("data-infinity-status-border")).toBe(true);
      const desktopDot = document.querySelector('[data-infinity-desktop-status="Completed"]')!;
      const titleDot = paneOf(second!.id)!.querySelector(
        '[data-infinity-pane-status="Completed"] > *',
      )!;
      expect(getComputedStyle(titleDot).backgroundColor).toBe(
        getComputedStyle(desktopDot).backgroundColor,
      );

      paneOf(second!.id)!.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse" }),
      );
      await expect
        .poll(() => paneOf(second!.id)!.hasAttribute("data-infinity-status-border"))
        .toBe(false);
      expect(document.querySelector("[data-infinity-desktop-status]")).toBeNull();
      expect(paneOf(second!.id)!.querySelector("[data-infinity-pane-status]")).toBeNull();
      // Only the ordinary selection line is left, and nothing once another pane is selected.
      await expect
        .poll(() => getComputedStyle(paneOf(second!.id)!).borderTopColor)
        .toBe(selectedBorder);
      useInfinityStore
        .getState()
        .setFocusedPane(activeInfinityDesktop(useInfinityStore.getState()).id, first!.id);
      await sleep(250);
      expect(paneOf(second!.id)!.hasAttribute("data-infinity-status-border")).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("still renames a chat on a double-click of the title its header drags by", async () => {
    const ids = [threadId("rename-0"), threadId("rename-1")];
    seedRichThreads(ids, 4);
    seedMultiDesktopLayout(ids, [], 2);
    const screen = await mountInfinity();
    try {
      const pane = activeInfinityDesktop(useInfinityStore.getState()).panes[1]!;
      const title = () =>
        document.querySelector<HTMLElement>(`[data-infinity-pane="${pane.id}"] header h2`);
      await expect.poll(title, { timeout: 10_000 }).not.toBeNull();
      await userEvent.dblClick(title()!);
      await expect.poll(() => document.querySelector('[role="dialog"] input')).not.toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it("keeps zoomed row geometry gap-free and overlap-free on non-bottom row growth and updates scrollbar edge after pan", async () => {
    const ids = [threadId("zoom-0"), threadId("zoom-1")];
    seedRichThreads(ids, 30);
    const { d1 } = seedMultiDesktopLayout(ids, [], 2);
    const screen = await mountInfinity();
    try {
      await expect
        .poll(() => document.querySelectorAll('[data-chat-scroll-container="true"]').length, {
          timeout: 10_000,
        })
        .toBeGreaterThanOrEqual(2);
      await nextFrames(6);

      const pane0 = activeInfinityDesktop(useInfinityStore.getState()).panes[0]!;
      let seq = 100;
      for (const zoom of [0.5, 1.5, 1]) {
        useInfinityStore
          .getState()
          .setDesktopCamera(d1, centreInfinityCamera(pane0, zoom, METRICS));
        await nextFrames(6);
        const midId = MessageId.makeUnsafe(`zoom-mid-${zoom}`);
        const tailId = MessageId.makeUnsafe(`zoom-tail-${zoom}`);
        useStore.getState().applyOrchestrationEventsHotPath([
          makeDomainEvent(
            "thread.message-sent",
            {
              threadId: ids[0]!,
              messageId: midId,
              role: "assistant",
              text: `Middle row at ${zoom}x.`,
              turnId: TurnIdSchema.makeUnsafe(`turn-zoom-${zoom}`),
              streaming: true,
              source: "native",
              createdAt: "2026-09-01T01:10:00.000Z",
              updatedAt: "2026-09-01T01:10:01.000Z",
            },
            { sequence: seq++ },
          ),
          makeDomainEvent(
            "thread.message-sent",
            {
              threadId: ids[0]!,
              messageId: tailId,
              role: "user",
              text: `Tail row at ${zoom}x.`,
              turnId: TurnIdSchema.makeUnsafe(`turn-zoom-tail-${zoom}`),
              streaming: false,
              source: "native",
              createdAt: "2026-09-01T01:10:02.000Z",
              updatedAt: "2026-09-01T01:10:02.000Z",
            },
            { sequence: seq++ },
          ),
        ]);
        await nextFrames(8);
        const pane0El = document.querySelector<HTMLElement>(`[data-infinity-pane="${pane0.id}"]`)!;
        const midRow = pane0El.querySelector<HTMLElement>(`[data-message-id="${midId}"]`)!;
        const initialHeight = midRow.offsetHeight;
        useStore.getState().applyOrchestrationEventsHotPath([
          makeDomainEvent(
            "thread.message-sent",
            {
              threadId: ids[0]!,
              messageId: midId,
              role: "assistant",
              text: " Additional grown content forcing non-bottom height expansion. ".repeat(10),
              turnId: TurnIdSchema.makeUnsafe(`turn-zoom-${zoom}`),
              streaming: true,
              source: "native",
              createdAt: "2026-09-01T01:10:00.000Z",
              updatedAt: "2026-09-01T01:10:03.000Z",
            },
            { sequence: seq++ },
          ),
        ]);
        // A frame callback runs before the list's ResizeObserver has positioned the next row.
        for (let frame = 0; frame < 14; frame += 1) {
          await nextFrames(1);
          await new Promise<void>((resolve) => {
            const observer = new ResizeObserver(() => {
              observer.disconnect();
              resolve();
            });
            observer.observe(pane0El);
          });
          const geom = measureTimelineGeometry(pane0El)!;
          expect(geom.maxGapLayoutPx, `${zoom}x frame ${frame}`).toBeLessThanOrEqual(1);
          expect(geom.maxOverlapVisualPx, `${zoom}x frame ${frame}`).toBeLessThanOrEqual(1);
          expect(geom.firstRowOffsetWidth).toBeGreaterThan(300);
          expect(geom.firstRowRectWidth / geom.firstRowOffsetWidth).toBeCloseTo(zoom, 1);
        }
        expect(midRow.offsetHeight).toBeGreaterThan(initialHeight);
      }

      const pane0El = document.querySelector(`[data-infinity-pane="${pane0.id}"]`)!;
      const scroller = pane0El.querySelector<HTMLElement>('[data-chat-scroll-container="true"]')!;
      const before = scroller.getBoundingClientRect();
      scroller.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
          clientX: before.right - 5,
          clientY: before.top + 100,
        }),
      );
      expect(scroller.getAttribute("data-chat-scrollbar-edge")).toBe("true");

      useInfinityStore.getState().setDesktopCamera(d1, {
        ...centreInfinityCamera(pane0, 1, METRICS),
        x: centreInfinityCamera(pane0, 1, METRICS).x - 200,
      });
      await nextFrames(4);
      const after = scroller.getBoundingClientRect();
      scroller.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
          clientX: after.right - 5,
          clientY: after.top + 100,
        }),
      );
      expect(scroller.getAttribute("data-chat-scrollbar-edge")).toBe("true");
    } finally {
      await screen.unmount();
    }
  });

  it("auto-follows active streaming at bottom, preserves scrolled-away offsets in focused and neighboring panes, and settles cleanly on reconnect", async () => {
    const ids = [threadId("stream-0"), threadId("stream-1")];
    seedRichThreads(ids, 40);
    seedMultiDesktopLayout(ids, [], 2);
    const screen = await mountInfinity();
    try {
      await expect
        .poll(() => document.querySelectorAll('[data-chat-scroll-container="true"]').length, {
          timeout: 10_000,
        })
        .toBe(2);
      await nextFrames(6);

      const desktop = activeInfinityDesktop(useInfinityStore.getState());
      const pane0 = desktop.panes[0]!;
      const pane1 = desktop.panes[1]!;
      let seq = 500;
      let acc = "";
      for (let tick = 0; tick < 12; tick += 1) {
        const chunk = `Stream chunk ${tick} with **markdown** and \`code_${tick}\`. `;
        acc += chunk;
        useStore.getState().applyOrchestrationEventsHotPath([
          makeDomainEvent(
            "thread.message-sent",
            {
              threadId: ids[0]!,
              messageId: MessageId.makeUnsafe("live-stream-0"),
              role: "assistant",
              text: tick < 11 ? chunk : acc,
              turnId: TurnIdSchema.makeUnsafe("turn-live-0"),
              streaming: tick < 11,
              source: "native",
              createdAt: "2026-09-01T01:00:00.000Z",
              updatedAt: new Date(Date.UTC(2026, 8, 1, 1, 0, tick)).toISOString(),
            },
            { sequence: seq++ },
          ),
          makeDomainEvent(
            "thread.activity-appended",
            {
              threadId: ids[0]!,
              activity: {
                id: EventId.makeUnsafe(`act-live-${tick}`),
                createdAt: new Date(Date.UTC(2026, 8, 1, 1, 0, tick)).toISOString(),
                kind: "tool.completed",
                summary: `Step ${tick}`,
                tone: "tool",
                payload: {
                  itemType: "command_execution",
                  command: `echo ${tick}`,
                  status: "completed",
                },
                turnId: TurnIdSchema.makeUnsafe("turn-live-0"),
              },
            },
            { sequence: seq++ },
          ) as never,
        ]);
        await nextFrames(2);
      }
      const pane0El = document.querySelector(`[data-infinity-pane="${pane0.id}"]`)!;
      const scroller0 = pane0El.querySelector<HTMLElement>('[data-chat-scroll-container="true"]')!;
      // A frame callback runs before ResizeObserver applies follow for that frame's row growth.
      let height = scroller0.scrollHeight;
      let grew = false;
      for (let frame = 0; frame < 10; frame++) {
        await nextFrames(1);
        const nextHeight = scroller0.scrollHeight;
        grew = nextHeight > height;
        if (!grew) {
          expect(nextHeight - scroller0.clientHeight - scroller0.scrollTop).toBeLessThanOrEqual(4);
        }
        height = nextHeight;
      }
      if (grew) await nextFrames(1);

      const pane1El = document.querySelector(`[data-infinity-pane="${pane1.id}"]`)!;
      const geom0 = measureTimelineGeometry(pane0El)!;
      expect(geom0.distanceFromBottom).toBeLessThanOrEqual(4);
      expect(geom0.maxOverlapVisualPx).toBeLessThanOrEqual(1);

      const scroller1 = pane1El.querySelector<HTMLElement>('[data-chat-scroll-container="true"]')!;
      scroller0.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -120 }));
      scroller0.scrollTop = Math.max(0, scroller0.scrollHeight - scroller0.clientHeight - 500);
      scroller0.dispatchEvent(new Event("scroll"));
      scroller1.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -120 }));
      scroller1.scrollTop = Math.max(0, scroller1.scrollHeight - scroller1.clientHeight - 450);
      scroller1.dispatchEvent(new Event("scroll"));
      await nextFrames(4);
      const savedTop0 = scroller0.scrollTop;
      const savedTop1 = scroller1.scrollTop;

      let acc0 = "";
      let acc1 = "";
      for (let tick = 0; tick < 8; tick += 1) {
        const c0 = `Detached focused delta ${tick}. `.repeat(5);
        const c1 = `Detached neighbor delta ${tick}. `.repeat(5);
        acc0 += c0;
        acc1 += c1;
        useStore.getState().applyOrchestrationEventsHotPath([
          makeDomainEvent(
            "thread.message-sent",
            {
              threadId: ids[0]!,
              messageId: MessageId.makeUnsafe("detached-0"),
              role: "assistant",
              text: tick < 7 ? c0 : acc0,
              turnId: TurnIdSchema.makeUnsafe("turn-det-0"),
              streaming: tick < 7,
              source: "native",
              createdAt: "2026-09-01T01:20:00.000Z",
              updatedAt: new Date(Date.UTC(2026, 8, 1, 1, 20, tick)).toISOString(),
            },
            { sequence: seq++ },
          ),
          makeDomainEvent(
            "thread.message-sent",
            {
              threadId: ids[1]!,
              messageId: MessageId.makeUnsafe("detached-1"),
              role: "assistant",
              text: tick < 7 ? c1 : acc1,
              turnId: TurnIdSchema.makeUnsafe("turn-det-1"),
              streaming: tick < 7,
              source: "native",
              createdAt: "2026-09-01T01:20:00.000Z",
              updatedAt: new Date(Date.UTC(2026, 8, 1, 1, 20, tick)).toISOString(),
            },
            { sequence: seq++ },
          ),
        ]);
        await nextFrames(2);
      }
      await nextFrames(6);

      expect(Math.abs(scroller0.scrollTop - savedTop0)).toBeLessThanOrEqual(2);
      expect(Math.abs(scroller1.scrollTop - savedTop1)).toBeLessThanOrEqual(2);
    } finally {
      await screen.unmount();
    }
  });

  it.each(["ready", "empty", "late", "navigated"])(
    "restores the detached reading row after switching desktops (%s)",
    async (history) => {
      seedRichThreads([threadId("read"), threadId("away")], 40);
      const { d1, d2 } = seedMultiDesktopLayout([threadId("read")], [threadId("away")]);
      const screen = await mountInfinity();
      try {
        const paneId = activeInfinityDesktop(useInfinityStore.getState()).panes[0]!.id;
        const transcript = () =>
          document.querySelector<HTMLElement>(
            `[data-infinity-pane="${paneId}"] [data-chat-scroll-container]`,
          );
        await expect.poll(transcript).not.toBeNull();
        await nextFrames(10);
        const scroller = transcript()!;
        scroller.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -300 }));
        scroller.scrollTop = Math.max(0, scroller.scrollTop - 1600);
        scroller.dispatchEvent(new Event("scroll"));
        await nextFrames(6);
        const firstVisible = () => {
          const el = transcript()!;
          const top = el.getBoundingClientRect().top;
          const row = [...el.querySelectorAll<HTMLElement>("[data-timeline-row-kind]")]
            .filter((r) => r.getBoundingClientRect().bottom > top + 1)
            .toSorted((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]!;
          return {
            text: row.innerText.slice(0, 50),
            offset: row.getBoundingClientRect().top - top,
          };
        };
        const before = firstVisible();
        expect(before.text.length).toBeGreaterThan(0);
        useInfinityStore.getState().setActiveDesktop(d2);
        await expect.poll(transcript).toBeNull();
        const id = threadId("read");
        const allIds = useStore.getState().messageIdsByThreadId!;
        if (history !== "ready") {
          useStore.setState({
            messageIdsByThreadId: {
              ...allIds,
              [id]: history === "empty" ? [] : allIds[id]!.slice(-12),
            },
          });
        }
        useInfinityStore.getState().setActiveDesktop(d1);
        if (history === "empty") {
          await nextFrames(12);
          useStore.setState({ messageIdsByThreadId: allIds });
        }
        await expect.poll(transcript).not.toBeNull();
        await nextFrames(12);
        if (history === "navigated" || history === "late") {
          expect(firstVisible().text).not.toBe(before.text);
          const interim = transcript()!;
          if (history === "navigated") {
            interim.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -150 }));
            interim.scrollTop -= 150;
            await nextFrames(5);
          }
          const interimRow = firstVisible();
          useStore.setState({ messageIdsByThreadId: allIds });
          await nextFrames(12);
          if (history === "navigated") {
            expect(firstVisible().text).toBe(interimRow.text);
            return;
          }
        }
        const after = firstVisible();
        expect(after.text).toBe(before.text);
        expect(Math.abs(after.offset - before.offset)).toBeLessThanOrEqual(2);
      } finally {
        await screen.unmount();
      }
    },
  );

  it("keeps swipe momentum separate from keyboard, pinch, desktop and in-chat input", async () => {
    const ids = Array.from({ length: 6 }, (_, i) => threadId(`int-${i}`));
    seedRichThreads(ids, 20);
    const { d1, d2 } = seedMultiDesktopLayout(ids.slice(0, 4), ids.slice(4), 4);
    const screen = await mountInfinity();
    try {
      await expect
        .poll(() => document.querySelectorAll('[data-chat-scroll-container="true"]').length, {
          timeout: 10_000,
        })
        .toBeGreaterThanOrEqual(2);
      await nextFrames(6);

      const vp = viewport();
      const desktop1 = activeInfinityDesktop(useInfinityStore.getState());
      const pane0 = desktop1.panes[0]!;
      const pane1 = desktop1.panes[1]!;

      useInfinityStore.getState().setCentered(false);
      useInfinityStore.getState().setFocusedPane(d1, pane0.id);
      useInfinityStore.getState().setDesktopCamera(d1, centreInfinityCamera(pane0, 1, METRICS));
      await nextFrames(4);
      wheel(vp, { deltaX: 40, deltaY: 0 });
      wheel(vp, { deltaX: 35, deltaY: 0 });
      vp.focus();
      key(vp, { key: "ArrowRight", code: "ArrowRight" });
      await sleep(16);
      wheel(vp, { deltaX: 28, deltaY: 0 });
      await sleep(16);
      wheel(vp, { deltaX: 22, deltaY: 0 });
      const expectedPane1Cam = centreInfinityCamera(pane1, 1, METRICS);
      await expect
        .poll(
          () =>
            Math.abs(
              activeInfinityDesktop(useInfinityStore.getState()).camera!.x - expectedPane1Cam.x,
            ),
          { timeout: 3000 },
        )
        .toBeLessThan(2);

      useInfinityStore.getState().setCentered(false);
      useInfinityStore.getState().setFocusedPane(d1, pane0.id);
      useInfinityStore.getState().setDesktopCamera(d1, centreInfinityCamera(pane0, 1, METRICS));
      await nextFrames(4);
      wheel(vp, { deltaX: 60, deltaY: 0 });
      wheel(vp, { deltaX: 55, deltaY: 0 });
      key(vp, { key: "l", code: "KeyL" });
      for (const dx of [50, 46, 42, 38, 34, 30]) {
        wheel(vp, { deltaX: dx, deltaY: 0 });
        await sleep(16);
      }
      await sleep(220);
      expect(useInfinityStore.getState().centered).toBe(true);
      expect(activeInfinityDesktop(useInfinityStore.getState()).focusedPaneId).toBe(pane0.id);

      const centredPane0Cam = centreInfinityCamera(pane0, 1, METRICS);
      wheel(vp, { deltaX: 25, deltaY: 0 });
      wheel(vp, { deltaX: 25, deltaY: 0 });
      key(vp, { key: "l", code: "KeyL" });
      await nextFrames(4);
      expect(useInfinityStore.getState().centered).toBe(false);
      const worldStyle =
        document.querySelector<HTMLElement>("[data-infinity-world]")!.style.transform;
      expect(worldStyle).toContain(`translate(${centredPane0Cam.x}px, ${centredPane0Cam.y}px)`);

      await sleep(180);
      useInfinityStore.getState().setCentered(true);
      useInfinityStore.getState().setDesktopCamera(d1, centredPane0Cam);
      await nextFrames(4);
      wheel(vp, { deltaX: 25, deltaY: 0 });
      wheel(vp, { deltaX: 25, deltaY: 0 });
      for (const listener of windowSwipeListeners) listener("right");
      await expect
        .poll(() => useInfinityStore.getState().activeDesktopId, { timeout: 2000 })
        .toBe(d2);
      const savedD1Cam = useInfinityStore
        .getState()
        .desktops.find((entry) => entry.id === d1)!.camera!;
      expect(Math.abs(savedD1Cam.x - centredPane0Cam.x)).toBeLessThan(1);

      await expect
        .poll(() => document.querySelector("[data-infinity-desktop-snapshot]"), { timeout: 3000 })
        .toBeNull();
      for (const listener of windowSwipeListeners) listener("left");
      await expect
        .poll(() => useInfinityStore.getState().activeDesktopId, { timeout: 2000 })
        .toBe(d1);
      await expect
        .poll(() => document.querySelector("[data-infinity-desktop-snapshot]"), { timeout: 3000 })
        .toBeNull();

      await sleep(180);
      wheel(vp, { deltaX: 15, deltaY: 0 });
      wheel(vp, { deltaY: -4, ctrlKey: true });
      wheel(vp, { deltaY: 4, ctrlKey: true });
      await sleep(40);
      wheel(vp, { deltaX: 60, deltaY: 0 }); // notch-sized swipe -> moves to pane1
      await expect
        .poll(() => activeInfinityDesktop(useInfinityStore.getState()).focusedPaneId, {
          timeout: 2000,
        })
        .toBe(pane1.id);

      await sleep(180);
      useInfinityStore.getState().setFocusedPane(d1, pane0.id);
      useInfinityStore.getState().setDesktopCamera(d1, centredPane0Cam);
      await nextFrames(6);
      const pane0El = document.querySelector(`[data-infinity-pane="${pane0.id}"]`)!;
      const widePre = [...pane0El.querySelectorAll("pre")].find(
        (el) => el.scrollWidth > el.clientWidth + 1,
      );
      const wideTableWrap = [...pane0El.querySelectorAll("table")]
        .map((table) => table.parentElement)
        .find((el) => el && el.scrollWidth > el.clientWidth + 1);
      expect(widePre).toBeTruthy();
      expect(wideTableWrap).toBeTruthy();
      expect(wheel(widePre!, { deltaX: 40, deltaY: 0 }).defaultPrevented).toBe(false);
      await sleep(180);
      expect(wheel(wideTableWrap!, { deltaX: 40, deltaY: 0 }).defaultPrevented).toBe(false);

      vp.focus();
      const imeEvent = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "ArrowRight",
        isComposing: true,
      });
      vp.dispatchEvent(imeEvent);
      expect(activeInfinityDesktop(useInfinityStore.getState()).focusedPaneId).toBe(pane0.id);

      key(vp, { key: "f", code: "KeyF" });
      await expect
        .poll(() => document.querySelector("[data-infinity-full-screen]") !== null, {
          timeout: 2000,
        })
        .toBe(true);
      for (const listener of windowSwipeListeners) listener("right");
      await nextFrames(2);
      expect(useInfinityStore.getState().activeDesktopId).toBe(d1);

      key(vp, { key: "Escape", code: "Escape" });
      await expect
        .poll(() => document.querySelector("[data-infinity-full-screen]"), { timeout: 2000 })
        .toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it("enforces live pane budget and preserves static pane previews when demoted thread messages are evicted", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => threadId(`budget-${i}`));
    seedRichThreads(ids, 24);
    const { d1 } = seedMultiDesktopLayout(ids, [], 4);
    const screen = await mountInfinity();
    try {
      await expect
        .poll(() => document.querySelectorAll('[data-chat-scroll-container="true"]').length, {
          timeout: 10_000,
        })
        .toBe(4);
      expect(
        document.querySelectorAll('[data-chat-scroll-container="true"]').length,
      ).toBeLessThanOrEqual(4);

      const desktop = activeInfinityDesktop(useInfinityStore.getState());
      const pane0 = desktop.panes[0]!;
      const pane8 = desktop.panes[8]!;

      useInfinityStore.getState().setFocusedPane(d1, pane8.id);
      useInfinityStore.getState().setDesktopCamera(d1, centreInfinityCamera(pane8, 1, METRICS));
      await expect
        .poll(() => !useInfinityStore.getState().liveThreadIds.includes(ids[0]!), {
          timeout: 5000,
        })
        .toBe(true);

      useStore.setState((state) => ({
        messageIdsByThreadId: { ...state.messageIdsByThreadId, [ids[0]!]: [] },
        messageByThreadId: { ...state.messageByThreadId, [ids[0]!]: {} },
      }));

      useInfinityStore.getState().setDesktopCamera(d1, {
        ...centreInfinityCamera(pane8, 0.45, METRICS),
      });
      await expect
        .poll(
          () =>
            document.querySelector(
              `[data-infinity-pane="${pane0.id}"] [data-infinity-static-pane]`,
            ) !== null,
          { timeout: 5000 },
        )
        .toBe(true);

      const staticEl = document.querySelector(
        `[data-infinity-pane="${pane0.id}"] [data-infinity-static-pane]`,
      )!;
      expect(staticEl.textContent).toContain("Final Section");
      expect(
        document.querySelectorAll('[data-chat-scroll-container="true"]').length,
      ).toBeLessThanOrEqual(4);
    } finally {
      await screen.unmount();
    }
  });
});
