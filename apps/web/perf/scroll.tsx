import "../src/index.css";

import { MessageId, ThreadId, TurnId } from "@synara/contracts";
import type { LegendListRef } from "@legendapp/list/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";

import { ChatTranscriptPane } from "../src/components/chat/ChatTranscriptPane";
import { composerTranscriptBottomInsetPx } from "../src/components/chat/composerOverlay";
import { useChatTranscriptScroll } from "../src/components/chat/useChatTranscriptScroll";
import { installCostToggleStyles, sleep } from "./metrics";
import { assistantText, buildStreamCorpus, isoAt } from "./workload";

type TimelineEntries = ComponentProps<typeof ChatTranscriptPane>["timelineEntries"];

type FrameSample = {
  time: number;
  scrollTop: number;
  scrollHeight: number;
  blankPx: number;
  rows: Record<string, number>;
};

declare global {
  interface Window {
    __synaraScroll: {
      startSampling: () => void;
      stopSampling: () => FrameSample[];
      setStreaming: (streaming: boolean) => void;
      scroller: () => HTMLElement;
    };
  }
}

const params = new URLSearchParams(window.location.search);
const turnCount = Math.max(1, Number(params.get("turns") ?? 60));
const withImages = params.get("images") !== "0";
const THREAD_ID = ThreadId.makeUnsafe("scroll-perf-thread");
const COMPOSER_INSET_PX = composerTranscriptBottomInsetPx(148);
const NOOP = () => {};
const EMPTY_TURN_DIFFS = new Map();
const EMPTY_REVERT_COUNTS = new Map();
const STREAM_TURN_ID = TurnId.makeUnsafe("scroll-turn-streaming");
const STREAM_CORPUS = buildStreamCorpus(60_000);

installCostToggleStyles();

function table(index: number): string {
  return [
    "| Check | Before | After | Notes |",
    "| --- | ---: | ---: | --- |",
    ...Array.from(
      { length: 4 + (index % 5) },
      (_, row) =>
        `| Case ${index}.${row} | ${row * 13} ms | ${row * 7} ms | \`module-${row}.ts\` stays stable while the list measures it |`,
    ),
  ].join("\n");
}

function answerText(index: number): string {
  const parts = [assistantText(index)];
  if (index % 3 === 0) parts.push(table(index));
  if (index % 4 === 1) {
    parts.push(
      `\`\`\`tsx\n${Array.from({ length: 12 + (index % 20) }, (_, line) => `export const value${line} = compute(${line}, "row-${index}");`).join("\n")}\n\`\`\``,
    );
  }
  if (withImages && index % 3 === 1) {
    parts.push(`![Local shot ${index}](/tmp/scroll-perf/shot-${index}.png)`);
  }
  if (withImages && index % 5 === 2) {
    parts.push(`![Remote shot ${index}](${window.location.origin}/perf-image/${index}.png)`);
  }
  parts.push("A closing paragraph with **bold** text and a `code` span that wraps over the line.");
  return parts.join("\n\n");
}

function settledEntries(): TimelineEntries {
  const entries: TimelineEntries = [];
  let clock = 0;
  for (let turn = 0; turn < turnCount; turn += 1) {
    const turnId = TurnId.makeUnsafe(`scroll-turn-${turn}`);
    const userId = MessageId.makeUnsafe(`scroll-user-${turn}`);
    entries.push({
      id: userId,
      kind: "message",
      createdAt: isoAt((clock += 1)),
      message: {
        id: userId,
        role: "user",
        text: `Request ${turn}: ${"check how the transcript behaves here. ".repeat(1 + (turn % 6))}`,
        createdAt: isoAt(clock),
        streaming: false,
      },
    });
    for (let tool = 0; tool < turn % 5; tool += 1) {
      const id = `scroll-work-${turn}-${tool}`;
      entries.push({
        id,
        kind: "work",
        createdAt: isoAt((clock += 1)),
        entry: {
          id,
          turnId,
          createdAt: isoAt(clock),
          label: `Read module-${tool}.ts`,
          toolTitle: "Read file",
          tone: "tool",
        },
      });
    }
    const answerId = MessageId.makeUnsafe(`scroll-answer-${turn}`);
    entries.push({
      id: answerId,
      kind: "message",
      createdAt: isoAt((clock += 1)),
      message: {
        id: answerId,
        role: "assistant",
        turnId,
        text: answerText(turn),
        createdAt: isoAt(clock),
        completedAt: isoAt((clock += 1)),
        streaming: false,
      },
    });
  }
  return entries;
}

function streamingEntry(text: string): TimelineEntries[number] {
  const id = MessageId.makeUnsafe("scroll-answer-streaming");
  return {
    id,
    kind: "message",
    createdAt: isoAt(100_000),
    message: {
      id,
      role: "assistant",
      turnId: STREAM_TURN_ID,
      text,
      createdAt: isoAt(100_000),
      streaming: true,
    },
  };
}

function scroller(): HTMLElement {
  const node = document.querySelector<HTMLElement>("[data-chat-scroll-container='true']");
  if (!node) throw new Error("Transcript scroll container is not mounted.");
  return node;
}

function readFrame(time: number): FrameSample {
  const node = scroller();
  const view = node.getBoundingClientRect();
  const rows: Record<string, number> = {};
  const spans: [number, number][] = [];
  for (const row of node.querySelectorAll<HTMLElement>("[data-timeline-row-kind]")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= view.top || rect.top >= view.bottom) continue;
    if (row.dataset.messageId) rows[row.dataset.messageId] = rect.top - view.top;
    spans.push([Math.max(rect.top, view.top), Math.min(rect.bottom, view.bottom)]);
  }
  spans.sort((left, right) => left[0] - right[0]);
  const contentTop = view.top + Math.max(0, 40 - node.scrollTop);
  const contentBottom = Math.min(
    view.bottom,
    view.top + node.scrollHeight - node.scrollTop - COMPOSER_INSET_PX - 60,
  );
  let cursor = contentTop;
  let blankPx = 0;
  for (const [top, bottom] of spans) {
    blankPx += Math.max(0, Math.min(top, contentBottom) - cursor);
    cursor = Math.max(cursor, bottom);
  }
  blankPx += Math.max(0, contentBottom - cursor);
  return {
    time,
    scrollTop: node.scrollTop,
    scrollHeight: node.scrollHeight,
    blankPx: Math.round(blankPx),
    rows,
  };
}

let samples: FrameSample[] = [];
let sampling = false;
const afterPaint = new MessageChannel();
let frameTime = 0;
afterPaint.port1.addEventListener("message", () => {
  if (sampling) samples.push(readFrame(frameTime));
});
afterPaint.port1.start();
function sampleFrame(now: number): void {
  if (!sampling) return;
  frameTime = now;
  afterPaint.port2.postMessage(null);
  requestAnimationFrame(sampleFrame);
}

function ScrollHarness() {
  const [streaming, setStreaming] = useState(false);
  const [streamedChars, setStreamedChars] = useState(0);
  const listRef = useRef<LegendListRef | null>(null);
  const settled = useMemo(settledEntries, []);
  const timelineEntries = useMemo(
    () =>
      streaming || streamedChars > 0
        ? [...settled, streamingEntry(STREAM_CORPUS.slice(0, streamedChars))]
        : settled,
    [settled, streaming, streamedChars],
  );
  useEffect(() => {
    if (!streaming) return;
    let active = true;
    void (async () => {
      while (active) {
        await sleep(60);
        setStreamedChars((count) => Math.min(STREAM_CORPUS.length, count + 48));
      }
    })();
    return () => {
      active = false;
    };
  }, [streaming]);
  useEffect(() => {
    window.__synaraScroll = {
      startSampling: () => {
        samples = [];
        sampling = true;
        requestAnimationFrame(sampleFrame);
      },
      stopSampling: () => {
        sampling = false;
        return samples;
      },
      setStreaming,
      scroller,
    };
  }, []);
  const scroll = useChatTranscriptScroll({
    activeThreadId: THREAD_ID,
    legendListRef: listRef,
    timelineEntries,
    hasStreamingAssistantText: streaming,
    composerTranscriptInsetPx: COMPOSER_INSET_PX,
    isInactiveSplitPane: false,
  });

  return (
    <main className="flex h-screen min-h-0 w-screen bg-background text-foreground">
      <ChatTranscriptPane
        activeThreadId={THREAD_ID}
        activeTurnId={streaming ? STREAM_TURN_ID : null}
        activeTurnInProgress={streaming}
        activeTurnStartedAt={streaming ? isoAt(100_000) : null}
        chatFontSizePx={15}
        contentInsetBottomPx={COMPOSER_INSET_PX}
        emptyStateProjectName={undefined}
        hasMessages
        isRevertingCheckpoint={false}
        isWorking={streaming}
        followLiveOutput={!scroll.isUserScrollDetached}
        listRef={listRef}
        markdownCwd="/tmp/scroll-perf"
        onExpandTimelineImage={NOOP}
        onMessagesClickCapture={scroll.onMessagesClickCaptureBase}
        onMessagesMouseUp={NOOP}
        onMessagesPointerCancel={scroll.onMessagesPointerCancelBase}
        onMessagesPointerDown={scroll.onMessagesPointerDownBase}
        onMessagesPointerUp={scroll.onMessagesPointerUpBase}
        onMessagesScroll={scroll.onMessagesScrollBase}
        onMessagesTouchEnd={scroll.onMessagesTouchEndBase}
        onMessagesTouchMove={scroll.onMessagesTouchMoveBase}
        onMessagesTouchStart={scroll.onMessagesTouchStartBase}
        onMessagesWheel={scroll.onMessagesWheelBase}
        onIsAtEndChange={scroll.onIsAtEndChange}
        onOpenTurnDiff={NOOP}
        onOpenThread={NOOP}
        onRevertUserMessage={NOOP}
        onScrollToBottom={scroll.onScrollToBottom}
        onToggleWorkGroup={NOOP}
        resolvedTheme="light"
        revertTurnCountByUserMessageId={EMPTY_REVERT_COUNTS}
        scrollButtonVisible={scroll.showScrollToBottom}
        terminalWorkspaceTerminalTabActive={false}
        timelineEntries={timelineEntries}
        timestampFormat="locale"
        turnDiffSummaryByAssistantMessageId={EMPTY_TURN_DIFFS}
        workspaceRoot="/tmp/scroll-perf"
        worktreeSetup={null}
      />
    </main>
  );
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element.");

createRoot(rootElement).render(
  <QueryClientProvider client={new QueryClient()}>
    <ScrollHarness />
  </QueryClientProvider>,
);
