import type { LegendListRef } from "@legendapp/list/react";
import { ThreadId } from "@synara/contracts";
import { createRef, useLayoutEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { useChatTranscriptScroll } from "./useChatTranscriptScroll";
import type { TimelineEntry } from "../../session-logic";

const EMPTY_TIMELINE: [] = [];
const waitForFrames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

describe("transcript follow after switching threads", () => {
  it("anchors a clicked row in the transcript as its pane moves and zooms", async () => {
    const scroller = createRef<HTMLDivElement>();
    const spacer = createRef<HTMLDivElement>();
    const listRef = {
      current: {
        getScrollableNode: () => scroller.current,
        scrollToEnd: async () => {},
      } as unknown as LegendListRef,
    };
    function Harness() {
      const controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe("zoom-anchor"),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: false,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return (
        <div
          ref={scroller}
          onClickCapture={controls.onMessagesClickCaptureBase}
          style={{
            height: 200,
            width: 400,
            overflow: "auto",
            overflowAnchor: "none",
            transformOrigin: "top left",
          }}
        >
          <div ref={spacer} style={{ height: 350 }} />
          <button type="button">Details</button>
          <div style={{ height: 900 }} />
        </div>
      );
    }
    const screen = await render(<Harness />);
    try {
      const node = scroller.current!;
      node.scrollTop = 300;
      node.querySelector("button")!.click();
      spacer.current!.style.height = "390px";
      node.style.transform = "translateY(60px) scale(1.5)";
      await waitForFrames();
      expect(node.scrollTop).toBe(340);
    } finally {
      await screen.unmount();
    }
  });

  it("follows an idle destination after leaving a detached transcript", async () => {
    const node = document.createElement("div");
    Object.defineProperties(node, {
      scrollHeight: { value: 1_000 },
      clientHeight: { value: 200 },
      scrollTop: { value: 300, writable: true },
    });
    const scrollToEnd = vi.fn(async () => {
      node.scrollTop = 800;
    });
    const listRef = {
      current: {
        scrollToEnd,
        getScrollableNode: () => node,
      } as unknown as LegendListRef,
    };
    let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
    function Harness({
      threadId,
      timelineEntries = EMPTY_TIMELINE,
    }: {
      threadId: string;
      timelineEntries?: TimelineEntry[];
    }) {
      controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe(threadId),
        legendListRef: listRef,
        timelineEntries,
        hasStreamingAssistantText: false,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return null;
    }
    const screen = await render(<Harness threadId="first" />);
    try {
      await waitForFrames();
      controls!.onTranscriptNavigate();
      await screen.rerender(<Harness threadId="first" />);
      await waitForFrames();
      expect(controls!.isUserScrollDetached).toBe(true);

      for (const threadId of ["second", "first"]) {
        node.scrollTop = 300;
        scrollToEnd.mockClear();
        await screen.rerender(<Harness threadId={threadId} />);
        await waitForFrames();
        expect(controls!.isUserScrollDetached).toBe(false);
        expect(scrollToEnd).toHaveBeenCalledTimes(1);
        expect(node.scrollTop).toBe(800);
        scrollToEnd.mockClear();
        for (const detail of ["Inspecting the boundary", "Verifying cancellation"]) {
          await screen.rerender(
            <Harness
              threadId={threadId}
              timelineEntries={[
                {
                  kind: "work",
                  id: "live-reasoning",
                  createdAt: "2026-03-17T19:12:28.000Z",
                  entry: {
                    id: "live-reasoning",
                    createdAt: "2026-03-17T19:12:28.000Z",
                    tone: "tool",
                    label: "Reasoning trace",
                    toolCallId: "reasoning-item",
                    toolStatus: "running",
                    detail,
                  },
                },
              ]}
            />,
          );
          await waitForFrames();
          expect(scrollToEnd).not.toHaveBeenCalled();
        }
        controls!.onTranscriptNavigate();
        await screen.rerender(<Harness threadId={threadId} />);
      }
    } finally {
      await screen.unmount();
    }
  });

  it.each([false, true])(
    "keeps live follow during the scroll guard (switch while pending: %s)",
    async (switchWhilePending) => {
      let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
      const node = document.createElement("div");
      node.style.cssText = "height: 200px; overflow: auto";
      const content = document.createElement("div");
      content.style.height = "1000px";
      node.append(content);
      document.body.append(node);
      let lastEndScrollTime = 0;
      const listRef = {
        current: {
          scrollToEnd: async () => {
            lastEndScrollTime = performance.now();
            node.scrollTop = node.scrollHeight;
          },
          getScrollableNode: () => node,
        } as unknown as LegendListRef,
      };
      function Harness({ threadId }: { threadId: string }) {
        controls = useChatTranscriptScroll({
          activeThreadId: ThreadId.makeUnsafe(threadId),
          legendListRef: listRef,
          timelineEntries: EMPTY_TIMELINE,
          hasStreamingAssistantText: true,
          composerTranscriptInsetPx: 0,
          isInactiveSplitPane: false,
        });
        return null;
      }
      const screen = await render(<Harness threadId="first" />);
      try {
        await waitForFrames();
        await screen.rerender(<Harness threadId="second" />);
        await waitForFrames();
        expect(node.scrollHeight - node.clientHeight - node.scrollTop).toBe(0);
        content.style.height = "1600px";
        const notifyLayoutChange = () => {
          const clock = vi.spyOn(performance, "now").mockReturnValue(lastEndScrollTime);
          try {
            controls!.onIsAtEndChange(false);
          } finally {
            clock.mockRestore();
          }
        };
        notifyLayoutChange();
        if (switchWhilePending) {
          await screen.rerender(<Harness threadId="third" />);
          await waitForFrames();
          content.style.height = "2000px";
          notifyLayoutChange();
        }
        await vi.waitFor(() =>
          expect(node.scrollHeight - node.clientHeight - node.scrollTop).toBe(0),
        );
        expect(controls!.isUserScrollDetached).toBe(false);
      } finally {
        await screen.unmount();
        node.remove();
      }
    },
  );

  it("preserves send-anchor ownership when an idle destination starts streaming", async () => {
    const node = document.createElement("div");
    const scrollToEnd = vi.fn(async () => {});
    const listRef = {
      current: {
        scrollToEnd,
        getScrollableNode: () => node,
      } as unknown as LegendListRef,
    };
    let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
    function Harness({ threadId, streaming }: { threadId: string; streaming: boolean }) {
      controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe(threadId),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: streaming,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return null;
    }
    const screen = await render(<Harness threadId="first" streaming={false} />);
    try {
      await waitForFrames();
      await screen.rerender(<Harness threadId="second" streaming={false} />);
      await waitForFrames();
      scrollToEnd.mockClear();

      controls!.tailAnchorScrollInFlightRef.current = true;
      await screen.rerender(<Harness threadId="second" streaming />);
      await waitForFrames();
      expect(scrollToEnd).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });
});

function createOverflowingList(owner = document) {
  // Detached nodes have no layout, so model an overflowing viewport directly.
  const node = owner.createElement("div");
  Object.defineProperties(node, {
    scrollHeight: { value: 1_000 },
    clientHeight: { value: 200 },
    scrollTop: { value: 800, writable: true },
  });
  return {
    current: {
      scrollToEnd: vi.fn(async () => {}),
      getScrollableNode: () => node,
      getState: () => ({ isAtEnd: false }),
    } as unknown as LegendListRef,
  };
}

describe("transcript detach on reader gestures", () => {
  it.each([false, true])("detaches before the queued frame (child window %s)", async (child) => {
    const frame = child ? document.body.appendChild(document.createElement("iframe")) : null;
    const listRef = createOverflowingList(frame?.contentDocument ?? document);
    let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
    const committedFollow = { current: true };
    function List({ followLiveOutput }: { followLiveOutput: boolean }) {
      useLayoutEffect(() => {
        committedFollow.current = followLiveOutput;
      }, [followLiveOutput]);
      return null;
    }
    function Harness() {
      controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe("detach-frame"),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: true,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return <List followLiveOutput={!controls.isUserScrollDetached} />;
    }
    const screen = await render(<Harness />);
    try {
      await waitForFrames();
      expect(committedFollow.current).toBe(true);
      // Wheel input arrives in the same frame as animation callbacks, so the queued maintain-at-end callback runs before any deferred React render.
      requestAnimationFrame(() => {
        controls!.onMessagesWheelBase({ ctrlKey: false, deltaY: -120 } as never);
      });
      const followSeenByQueuedFrame = new Promise<boolean>((resolve) => {
        requestAnimationFrame(() => resolve(committedFollow.current));
      });
      expect(await followSeenByQueuedFrame).toBe(false);
    } finally {
      await screen.unmount();
      frame?.remove();
    }
  });

  it("detaches without a flushSync warning when a gesture lands inside a commit", async () => {
    const listRef = createOverflowingList();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let controls: ReturnType<typeof useChatTranscriptScroll> | undefined;
    function GestureDuringCommit({ fire }: { fire: boolean }) {
      useLayoutEffect(() => {
        if (fire) controls!.onMessagesPointerDownBase();
      }, [fire]);
      return null;
    }
    function Harness({ fire }: { fire: boolean }) {
      controls = useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe("detach-commit"),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: false,
        composerTranscriptInsetPx: 0,
        isInactiveSplitPane: false,
      });
      return <GestureDuringCommit fire={fire} />;
    }
    const screen = await render(<Harness fire={false} />);
    try {
      await waitForFrames();
      await screen.rerender(<Harness fire />);
      await waitForFrames();
      expect(controls!.isUserScrollDetached).toBe(true);
      expect(consoleError.mock.calls.some((call) => String(call[0]).includes("flushSync"))).toBe(
        false,
      );
    } finally {
      consoleError.mockRestore();
      await screen.unmount();
    }
  });
});

describe("transcript follow when the composer changes height", () => {
  it("keeps a reader at the end as it grows and leaves a reader who scrolled up in place", async () => {
    const node = document.createElement("div");
    node.style.cssText = "height: 200px; overflow: auto";
    const content = document.createElement("div");
    content.style.height = "1000px";
    node.append(content);
    document.body.append(node);
    const listRef = {
      current: {
        scrollToEnd: async () => {
          node.scrollTop = node.scrollHeight;
        },
        getScrollableNode: () => node,
      } as unknown as LegendListRef,
    };
    function Harness({ insetPx }: { insetPx: number }) {
      useChatTranscriptScroll({
        activeThreadId: ThreadId.makeUnsafe("thread"),
        legendListRef: listRef,
        timelineEntries: EMPTY_TIMELINE,
        hasStreamingAssistantText: false,
        composerTranscriptInsetPx: insetPx,
        isInactiveSplitPane: false,
      });
      return null;
    }
    const setInset = async (insetPx: number) => {
      content.style.paddingBottom = `${insetPx}px`;
      await screen.rerender(<Harness insetPx={insetPx} />);
      await waitForFrames();
    };
    const distanceFromEnd = () => node.scrollHeight - node.clientHeight - node.scrollTop;
    const screen = await render(<Harness insetPx={0} />);
    try {
      node.scrollTop = node.scrollHeight;
      await waitForFrames();

      for (const insetPx of [48, 96]) {
        await setInset(insetPx);
        expect(distanceFromEnd()).toBeLessThan(1);
      }

      node.scrollTop = 300;
      await waitForFrames();
      for (const insetPx of [144, 48, 0]) {
        await setInset(insetPx);
        expect(node.scrollTop).toBe(300);
      }
    } finally {
      await screen.unmount();
      node.remove();
    }
  });
});
