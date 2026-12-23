import "../src/index.css";

import {
  MessageId,
  ThreadId,
  TurnId,
  type OrchestrationEvent,
  type ProjectId,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Profiler } from "react";
import { createRoot } from "react-dom/client";

import { InfinityCanvas } from "../src/components/infinity/InfinityCanvas";
import { ToastProvider } from "../src/components/ui/toast";
import { activeInfinityDesktop } from "../src/infinity.logic";
import { useInfinityStore } from "../src/infinityStore";
import { createCanvasMotionHold } from "../src/lib/canvasMotion";
import { coalesceOrchestrationUiEvents } from "../src/orchestrationEventCoalescing";
import { useStore } from "../src/store";
import { makeDomainEvent, makeProject, makeState, makeThread } from "../src/storeTestFixtures";
import type { ChatMessage, SidebarThreadSummary } from "../src/types";
import { createFrameCollector, durationStats, frameReport, nextFrame, sleep } from "./metrics";
import { assistantText, buildStreamCorpus, isoAt } from "./workload";

const params = new URLSearchParams(location.search);
const paneCount = Number(params.get("panes") ?? 12);
const runningCount = Number(params.get("running") ?? paneCount);
const otherThreads = Number(params.get("others") ?? 300);
const columns = Number(params.get("columns") ?? 4);
const messageCount = Number(params.get("messages") ?? 60);
const STREAM_ID = MessageId.makeUnsafe("stream");
const project = makeProject({ id: "project-perf" as ProjectId, name: "perf", cwd: "/tmp/perf" });
const threadIds = Array.from({ length: paneCount + otherThreads }, (_, index) =>
  ThreadId.makeUnsafe(`perf-${index}`),
);
const paneThreadIds = threadIds.slice(0, paneCount);
const runningIds = paneThreadIds.slice(0, runningCount);
const turnIdOf = (id: ThreadId) => TurnId.makeUnsafe(`turn-${id}`);

function runningTurn(id: ThreadId) {
  return {
    turnId: turnIdOf(id),
    state: "running" as const,
    requestedAt: isoAt(0),
    startedAt: isoAt(0),
    completedAt: null,
    assistantMessageId: null,
  };
}

function runningSession(id: ThreadId) {
  return {
    provider: "codex" as const,
    status: "running" as const,
    orchestrationStatus: "running" as const,
    activeTurnId: turnIdOf(id),
    createdAt: isoAt(0),
    updatedAt: isoAt(0),
  };
}

function seedStores() {
  const state = makeState(makeThread({ id: threadIds[0]! }));
  state.projects = [project];
  state.threadIds = threadIds;
  state.threadsHydrated = true;
  const summaries: Record<string, SidebarThreadSummary> = {};
  threadIds.forEach((id, threadIndex) => {
    const running = threadIndex < runningCount;
    const onCanvas = threadIndex < paneCount;
    const messages: ChatMessage[] = Array.from(
      { length: onCanvas ? messageCount : 0 },
      (_, index) => ({
        id: MessageId.makeUnsafe(`${id}-message-${index}`),
        role: index % 2 ? "assistant" : "user",
        text: index % 2 ? assistantText(index) : `Representative request ${index}.`,
        createdAt: isoAt(index),
        streaming: false,
      }),
    );
    if (running) {
      messages.push({
        id: STREAM_ID,
        role: "assistant",
        text: buildStreamCorpus(1500),
        turnId: turnIdOf(id),
        createdAt: isoAt(messageCount),
        streaming: true,
      });
    }
    const thread = makeThread({
      id,
      title: `Agent ${threadIndex}`,
      projectId: project.id,
      messages,
      ...(running ? { latestTurn: runningTurn(id), session: runningSession(id) } : {}),
    });
    const entry = makeState(thread);
    for (const key of Object.keys(entry) as Array<keyof typeof entry>) {
      if (key.endsWith("ById") || key.endsWith("ByThreadId")) {
        Object.assign(state[key] as Record<string, unknown>, entry[key]);
      }
    }
    summaries[id] = {
      id,
      projectId: project.id,
      title: `Agent ${threadIndex}`,
      modelSelection: thread.modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      session: running ? runningSession(id) : null,
      latestTurn: running ? runningTurn(id) : null,
      createdAt: isoAt(0),
      updatedAt: isoAt(1),
      archivedAt: null,
      snoozedUntil: null,
      branch: null,
      worktreePath: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
      hasLiveTailWork: running,
      latestReplyPreview: `Preview reply for ${id}`,
      latestUserMessageAt: null,
      pendingBackgroundWorkCount: 0,
    } as SidebarThreadSummary;
  });
  state.sidebarThreadSummaryById = summaries;
  useStore.setState(state);

  const store = useInfinityStore.getState();
  const desktopId = activeInfinityDesktop(store).id;
  paneThreadIds.forEach((id, index) => {
    const { paneId } = store.addThreadPane(id, desktopId);
    store.movePane(desktopId, paneId, {
      col: index % columns,
      row: Math.floor(index / columns),
    });
  });
  const first = activeInfinityDesktop(useInfinityStore.getState()).panes[0];
  if (first) store.setFocusedPane(desktopId, first.id);
  useInfinityStore.setState({ hasHydrated: true });
}

localStorage.clear();
seedStores();

let commits = 0;
let renderMs = 0;
const client = new QueryClient({
  defaultOptions: { queries: { enabled: false, retry: false } },
});
const router = createRouter({
  history: createMemoryHistory({ initialEntries: ["/"] }),
  routeTree: createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ToastProvider>
          <Profiler
            id="infinity"
            onRender={(_id, _phase, duration) => {
              commits += 1;
              renderMs += duration;
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
              <InfinityCanvas
                header={({ center }) => (
                  <div className="@container flex h-11 w-full items-center">{center}</div>
                )}
              />
            </div>
          </Profiler>
        </ToastProvider>
      </QueryClientProvider>
    ),
  }),
});
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);

const longTasks: number[] = [];
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) longTasks.push(entry.duration);
}).observe({ type: "longtask" });

let sequence = 1;
/** What the server sends: deltas for the leased (live) chats, shell summaries for the rest. */
function startStreaming(): () => void {
  let tick = 0;
  let pending: OrchestrationEvent[] = [];
  const chunk = " Streaming **details** with `code` and context.";
  // As in __root.tsx: deltas wait for the 100 ms flush, which waits for the camera.
  const hold = createCanvasMotionHold(() => {
    const events = pending;
    pending = [];
    useStore.getState().applyOrchestrationEventsHotPath(coalesceOrchestrationUiEvents(events));
  });
  const timer = setInterval(() => {
    tick += 1;
    const liveIds = new Set<string>(useInfinityStore.getState().liveThreadIds);
    for (const id of runningIds) {
      if (!liveIds.has(id)) continue;
      pending.push(
        makeDomainEvent(
          "thread.message-sent",
          {
            threadId: id,
            messageId: STREAM_ID,
            role: "assistant",
            text: chunk,
            turnId: turnIdOf(id),
            streaming: true,
            source: "native",
            createdAt: isoAt(messageCount),
            updatedAt: isoAt(messageCount + sequence),
          },
          { sequence: sequence++ },
        ),
      );
    }
    if (pending.length > 0) hold.request();
    const id = runningIds[tick % runningIds.length];
    if (id) {
      useStore.setState((state) => ({
        sidebarThreadSummaryById: {
          ...state.sidebarThreadSummaryById,
          [id]: {
            ...state.sidebarThreadSummaryById[id]!,
            updatedAt: isoAt(tick),
            latestReplyPreview: `Reply ${tick}`,
          },
        },
      }));
    }
  }, 100);
  return () => {
    clearInterval(timer);
    hold.cancel();
  };
}

const viewport = () => document.querySelector<HTMLElement>("[data-infinity-viewport]")!;

function wheel(init: WheelEventInit) {
  const element = viewport();
  const rect = element.getBoundingClientRect();
  element.dispatchEvent(
    new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      ...init,
    }),
  );
}

/** Calls `step` once a frame for `durationMs`, with how far through the gesture it is. */
async function gesture(durationMs: number, step: (progress: number, frame: number) => void) {
  const startedAt = performance.now();
  for (let frame = 0; ; frame += 1) {
    const elapsed = performance.now() - startedAt;
    if (elapsed >= durationMs) return;
    step(elapsed / durationMs, frame);
    await nextFrame();
  }
}

const SWITCH_KEYS = ["ArrowRight", "ArrowRight", "ArrowDown", "ArrowLeft", "ArrowLeft", "ArrowUp"];

const scenarios = {
  still: (durationMs: number) => gesture(durationMs, () => {}),
  pan: (durationMs: number) =>
    gesture(durationMs, (progress) => {
      const angle = progress * Math.PI * 4;
      wheel({ deltaX: Math.cos(angle) * 28, deltaY: Math.sin(angle) * 18 });
    }),
  zoom: (durationMs: number) =>
    gesture(durationMs, (progress) => {
      wheel({ deltaY: Math.sin(progress * Math.PI * 4) * 9, ctrlKey: true });
    }),
  switchPanes: (durationMs: number) => {
    let pressed = -1;
    return gesture(durationMs, (progress) => {
      const index = Math.floor((progress * durationMs) / 500);
      if (index === pressed) return;
      pressed = index;
      viewport().focus({ preventScroll: true });
      viewport().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: SWITCH_KEYS[index % SWITCH_KEYS.length]!,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  },
};
const frameCollector = createFrameCollector();

async function run(input: {
  scenario: keyof typeof scenarios;
  zoom: number;
  streaming: boolean;
  durationMs?: number;
}) {
  const store = useInfinityStore.getState();
  const desktop = activeInfinityDesktop(store);
  const rect = viewport().getBoundingClientRect();
  store.setDesktopCamera(desktop.id, { x: rect.width * 0.1, y: 40, zoom: input.zoom });
  const stop = input.streaming ? startStreaming() : () => {};
  await sleep(1500);
  const liveChats = document.querySelectorAll("[data-chat-scroll-container='true']").length;
  commits = 0;
  renderMs = 0;
  longTasks.length = 0;
  performance.mark("scenario-start");
  frameCollector.start();
  await scenarios[input.scenario](input.durationMs ?? 4000);
  const frames = frameReport(frameCollector.stop());
  performance.mark("scenario-end");
  await sleep(50);
  stop();
  return { ...input, liveChats, commits, renderMs, frames, longTasks: durationStats(longTasks) };
}

Object.assign(window, { __synaraInfinityPerf: { run } });
