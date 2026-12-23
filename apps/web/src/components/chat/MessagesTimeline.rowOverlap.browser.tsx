import "../../index.css";

import { MessageId } from "@synara/contracts";
import { type LegendListRef } from "@legendapp/list/react";
import { useLayoutEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { MessagesTimeline } from "./MessagesTimeline";
import type { TimelineEntry } from "../../session-logic";

const VIEWPORT_HEIGHT_PX = 480;
const OVERLAP_SLACK_PX = 4;
const MAX_TOLERATED_OVERLAP_STREAK_FRAMES = 4;

function messageEntry(
  id: string,
  role: "user" | "assistant",
  text: string,
  streaming = false,
): TimelineEntry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: "2026-03-17T19:12:28.000Z",
    message: {
      id: MessageId.makeUnsafe(id),
      role,
      text,
      createdAt: "2026-03-17T19:12:28.000Z",
      streaming,
    },
  };
}

function commandEntry(
  id: string,
  command: string,
  toolStatus: "running" | "completed",
): TimelineEntry {
  return {
    id: `entry-${id}`,
    kind: "work",
    createdAt: "2026-03-17T19:12:28.000Z",
    entry: {
      id,
      createdAt: "2026-03-17T19:12:28.000Z",
      label: "Ran command",
      tone: "tool",
      itemType: "command_execution",
      toolStatus,
      command,
    },
  };
}

function thinkingEntry(id: string, label: string): TimelineEntry {
  return {
    id: `entry-${id}`,
    kind: "work",
    createdAt: "2026-03-17T19:12:28.000Z",
    entry: {
      id,
      createdAt: "2026-03-17T19:12:28.000Z",
      label,
      tone: "thinking",
    },
  };
}

function seedEntries(): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  for (let index = 0; index < 6; index += 1) {
    entries.push(messageEntry(`seed-user-${index}`, "user", `Earlier question ${index}.`));
    entries.push(
      messageEntry(
        `seed-assistant-${index}`,
        "assistant",
        `Earlier answer ${index}. ${"Some settled response text. ".repeat(6)}`,
      ),
    );
  }
  return entries;
}

interface HarnessHandle {
  listRef: React.RefObject<LegendListRef | null>;
  send: (messageId: string) => void;
  clearAnchor: () => void;
  update: (mutate: (current: TimelineEntry[]) => TimelineEntry[]) => void;
  setFollowLiveOutput: (follow: boolean) => void;
}

function RowOverlapTimeline({ handleRef }: { handleRef: { current: HarnessHandle | null } }) {
  const listRef = useRef<LegendListRef | null>(null);
  const [entries, setEntries] = useState<TimelineEntry[]>(seedEntries);
  const [tailAnchorMessageId, setTailAnchorMessageId] = useState<MessageId | null>(null);
  const [followLiveOutput, setFollowLiveOutput] = useState(false);

  useLayoutEffect(() => {
    handleRef.current = {
      listRef,
      send: (messageId: string) => {
        setEntries((current) => [
          ...current,
          messageEntry(messageId, "user", "Freshly sent question."),
        ]);
        setTailAnchorMessageId(MessageId.makeUnsafe(messageId));
      },
      clearAnchor: () => {
        setTailAnchorMessageId(null);
      },
      update: (mutate) => {
        setEntries((current) => mutate([...current]));
      },
      setFollowLiveOutput,
    };
  }, [handleRef]);

  return (
    <div style={{ height: VIEWPORT_HEIGHT_PX, width: "100%" }}>
      <MessagesTimeline
        hasMessages
        isWorking
        activeTurnInProgress
        activeTurnStartedAt="2026-03-17T19:12:29.000Z"
        listRef={listRef}
        tailAnchorMessageId={tailAnchorMessageId}
        followLiveOutput={followLiveOutput}
        timelineEntries={entries}
        turnDiffSummaryByAssistantMessageId={new Map()}
        nowIso="2026-03-17T19:12:30.000Z"
        expandedWorkGroups={{}}
        onToggleWorkGroup={() => {}}
        onOpenTurnDiff={() => {}}
        revertTurnCountByUserMessageId={new Map()}
        onRevertUserMessage={() => {}}
        isRevertingCheckpoint={false}
        onImageExpand={() => {}}
        markdownCwd={undefined}
        resolvedTheme="dark"
        timestampFormat="locale"
        workspaceRoot={undefined}
      />
    </div>
  );
}

function createTimelineHost(): HTMLDivElement {
  const host = document.createElement("div");
  host.style.cssText = `display:block;width:600px;height:${VIEWPORT_HEIGHT_PX}px;overflow:hidden;`;
  document.body.append(host);
  return host;
}

type OverlapSample = {
  frame: number;
  overlapPx: number;
  pair: string;
};

function deepestRowOverlap(): { overlapPx: number; pair: string } {
  const rows = [...document.querySelectorAll<HTMLElement>("[data-timeline-row-kind]")]
    .map((row) => ({ row, rect: row.getBoundingClientRect() }))
    .filter(({ rect }) => rect.height > 0)
    .toSorted((left, right) => left.rect.top - right.rect.top);

  let overlapPx = 0;
  let pair = "";
  for (let index = 1; index < rows.length; index += 1) {
    const previous = rows[index - 1]!;
    const current = rows[index]!;
    const intrusion = previous.rect.bottom - current.rect.top;
    if (intrusion > overlapPx) {
      overlapPx = intrusion;
      pair = `${previous.row.dataset["timelineRowKind"]} -> ${current.row.dataset["timelineRowKind"]}`;
    }
  }
  return { overlapPx, pair };
}

function findSummaryTrigger(): HTMLButtonElement | null {
  return (
    [...document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find((button) =>
      (button.textContent ?? "").includes("commands"),
    ) ?? null
  );
}

async function nextFrame(): Promise<void> {
  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

const STREAM_COMMANDS = [
  "bun run lint",
  "bun run typecheck",
  "rg -n providerManager apps/server/src",
  "bun run test -- storeEventReducer",
  "git diff --stat",
  "node scripts/check.mjs",
  "git status --porcelain",
  "bun run build",
];

describe("MessagesTimeline row overlap under streaming", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("keeps a long transcript readable after batched updates and viewport resizing", async () => {
    const handleRef: { current: HarnessHandle | null } = { current: null };
    const host = createTimelineHost();
    const screen = await render(<RowOverlapTimeline handleRef={handleRef} />, { container: host });
    try {
      await expect.poll(() => handleRef.current?.listRef.current != null).toBe(true);
      handleRef.current!.update(() =>
        Array.from({ length: 240 }, (_, index) =>
          messageEntry(
            `history-${index}`,
            index % 2 === 0 ? "user" : "assistant",
            `History ${index}. ${"Variable length response text. ".repeat(1 + (index % 12))}`,
          ),
        ),
      );
      for (let frame = 0; frame < 10; frame += 1) await nextFrame();
      await handleRef.current!.listRef.current?.scrollToEnd({ animated: false });
      await expect
        .poll(() => document.querySelector('[data-message-id="history-239"]') != null)
        .toBe(true);
      for (let batch = 0; batch < 8; batch += 1) {
        host.style.width = batch % 2 === 0 ? "380px" : "800px";
        handleRef.current!.update((current) => [
          ...current,
          ...Array.from({ length: 12 }, (_, index) =>
            index % 2 === 0
              ? messageEntry(
                  `burst-${batch}-${index}`,
                  "assistant",
                  "Batched narration. ".repeat(5 + index),
                )
              : commandEntry(`burst-${batch}-${index}`, `echo step-${index}`, "completed"),
          ),
        ]);
        for (let frame = 0; frame < 2; frame += 1) await nextFrame();
        await handleRef.current!.listRef.current?.scrollToEnd({ animated: false });
        await expect
          .poll(() => document.querySelector(`[data-message-id="burst-${batch}-10"]`) != null)
          .toBe(true);
        for (let frame = 0; frame < 20; frame += 1) await nextFrame();
        expect(deepestRowOverlap().overlapPx, `batch ${batch}`).toBeLessThanOrEqual(1);
      }
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("lays rows out in its own pixels inside a scaled container (a zoomed canvas)", async () => {
    const handleRef: { current: HarnessHandle | null } = { current: null };
    const host = createTimelineHost();
    // Synara Infinity draws chats inside a CSS-scaled canvas; rows measured there must not
    // shrink by the scale, or they overlap at that zoom and after it.
    host.style.transform = "scale(0.5)";
    host.style.transformOrigin = "top left";
    const screen = await render(<RowOverlapTimeline handleRef={handleRef} />, { container: host });
    try {
      await expect.poll(() => handleRef.current?.listRef.current != null).toBe(true);
      handleRef.current!.update((current) => [
        ...current,
        ...Array.from({ length: 8 }, (_, index) =>
          messageEntry(
            `scaled-${index}`,
            "assistant",
            "Measured while zoomed out. ".repeat(4 + index),
          ),
        ),
      ]);
      for (let frame = 0; frame < 20; frame += 1) await nextFrame();
      expect(deepestRowOverlap().overlapPx, "while scaled").toBeLessThanOrEqual(1);
      host.style.transform = "none";
      for (let frame = 0; frame < 20; frame += 1) await nextFrame();
      expect(deepestRowOverlap().overlapPx, "back at 100%").toBeLessThanOrEqual(1);
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("holds the text being read still when a row above it grows during a streamed reply", async () => {
    const handleRef: { current: HarnessHandle | null } = { current: null };
    const host = createTimelineHost();
    const screen = await render(<RowOverlapTimeline handleRef={handleRef} />, { container: host });
    const afterPaint = new MessageChannel();
    try {
      await expect.poll(() => handleRef.current?.listRef.current != null).toBe(true);
      const handle = handleRef.current!;
      let reply = "Streaming reply.";
      const stream = () => {
        reply += " More streamed words arrive.";
        handle.update((current) => [
          ...current.filter((entry) => entry.id !== "entry-live"),
          messageEntry("live", "assistant", reply, true),
        ]);
      };
      handle.update(() =>
        Array.from({ length: 60 }, (_, index) =>
          messageEntry(
            `read-${index}`,
            index % 2 === 0 ? "user" : "assistant",
            `Message ${index}. ${"Settled response text. ".repeat(12)}`,
          ),
        ),
      );
      stream();
      const node = () => handle.listRef.current!.getScrollableNode() as HTMLElement;
      await handle.listRef.current!.scrollToIndex({ index: 30, animated: false });
      for (let frame = 0; frame < 20; frame += 1) await nextFrame();

      const rowsOnScreen = () => {
        const view = node().getBoundingClientRect();
        return new Map(
          [...document.querySelectorAll<HTMLElement>("[data-message-id]")]
            .map((row) => [row, row.getBoundingClientRect()] as const)
            .filter(([, rect]) => rect.top >= view.top && rect.top < view.bottom)
            .map(([row, rect]) => [row.dataset["messageId"]!, rect.top - view.top] as const),
        );
      };
      const paintedFrame = () =>
        new Promise<Map<string, number>>((resolve) => {
          afterPaint.port1.onmessage = () => resolve(rowsOnScreen());
          requestAnimationFrame(() => afterPaint.port2.postMessage(null));
        });

      for (const scrolledBy of [0, -400, -400]) {
        stream();
        await nextFrame();
        node().scrollTop += scrolledBy;
        await nextFrame();
        await nextFrame();
        const before = await paintedFrame();
        expect(before.size).toBeGreaterThan(1);
        const view = node().getBoundingClientRect();
        const above = [...document.querySelectorAll<HTMLElement>("[data-message-id]")].findLast(
          (row) => row.getBoundingClientRect().bottom <= view.top,
        )!;
        stream();
        above.style.paddingBottom = `${Number.parseFloat(above.style.paddingBottom || "0") + 160}px`;
        for (let frame = 0; frame < 6; frame += 1) {
          const painted = await paintedFrame();
          for (const [id, top] of before) {
            expect(painted.get(id), `${id}, frame ${frame}, scroll ${scrolledBy}`).toBeCloseTo(
              top,
              0,
            );
          }
        }
      }
    } finally {
      afterPaint.port1.close();
      await screen.unmount();
      host.remove();
    }
  });

  it("keeps virtualized rows from overlapping while tool calls stream, groups collapse, and disclosures animate", async () => {
    const handleRef: { current: HarnessHandle | null } = { current: null };
    const host = createTimelineHost();
    const screen = await render(<RowOverlapTimeline handleRef={handleRef} />, {
      container: host,
    });

    try {
      const handle = () => {
        if (!handleRef.current) throw new Error("harness not mounted");
        return handleRef.current;
      };

      await expect.poll(() => handle().listRef.current?.getScrollableNode?.() != null).toBe(true);
      for (let frame = 0; frame < 3; frame += 1) {
        await nextFrame();
      }
      void handle().listRef.current?.scrollToEnd?.({ animated: false });
      await nextFrame();

      handle().send("overlap-sent-message");
      handle().setFollowLiveOutput(false);

      let narrationText = "";
      let secondNarrationText = "";
      let commandCount = 0;
      const overlapSamples: OverlapSample[] = [];
      let overlapStreakFrames = 0;
      let worstOverlapStreakFrames = 0;

      const probe = document.createElement("div");
      probe.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;";
      document.body.append(probe);
      let sampleFrame = -1;
      const samplerObserver = new ResizeObserver(() => {
        if (sampleFrame < 0) {
          return;
        }
        const { overlapPx, pair } = deepestRowOverlap();
        if (overlapPx > OVERLAP_SLACK_PX) {
          overlapSamples.push({ frame: sampleFrame, overlapPx, pair });
          overlapStreakFrames += 1;
          worstOverlapStreakFrames = Math.max(worstOverlapStreakFrames, overlapStreakFrames);
        } else {
          overlapStreakFrames = 0;
        }
      });
      samplerObserver.observe(probe);

      const applyStreamStep = (frame: number) => {
        handle().update((current) => {
          const next = current.filter(
            (entry) =>
              !entry.id.startsWith("entry-narration-") && !entry.id.startsWith("entry-stream-"),
          );
          if (frame % 3 === 0 && frame < 90) {
            narrationText += "Streaming narration text that keeps growing. ";
          }
          if (frame >= 90 && frame % 3 === 0 && frame < 150) {
            secondNarrationText += "Second narration block after the tools ran. ";
          }
          if (frame % 8 === 4 && commandCount < STREAM_COMMANDS.length && frame < 90) {
            commandCount += 1;
          }
          const commands = STREAM_COMMANDS.slice(0, commandCount).map((command, index) =>
            commandEntry(
              `stream-command-${index}`,
              command,
              index === commandCount - 1 && frame < 90 ? "running" : "completed",
            ),
          );
          const rebuilt = [...next];
          if (narrationText.length > 0) {
            rebuilt.push(messageEntry("narration-1", "assistant", narrationText, frame < 90));
          }
          const boundaryIndex = rebuilt.length;
          rebuilt.push(...commands);
          if (frame >= 56 && commandCount > 2) {
            rebuilt.splice(
              boundaryIndex + commandCount - 1,
              0,
              thinkingEntry("stream-think", "Weighing the next verification step"),
            );
          }
          if (secondNarrationText.length > 0) {
            rebuilt.push(
              messageEntry("narration-2", "assistant", secondNarrationText, frame < 150),
            );
          }
          return rebuilt;
        });
      };

      for (let frame = 0; frame < 170; frame += 1) {
        applyStreamStep(frame);
        if (frame === 40) {
          handle().clearAnchor();
        }
        if (frame === 95) {
          void handle().listRef.current?.scrollToEnd?.({ animated: false });
        }
        if (frame === 100) {
          findSummaryTrigger()?.click();
        }
        if (frame === 120) {
          findSummaryTrigger()?.click();
        }
        sampleFrame = frame;
        probe.style.height = `${1 + (frame % 2)}px`;
        await nextFrame();
      }
      sampleFrame = -1;
      samplerObserver.disconnect();
      probe.remove();

      handle().setFollowLiveOutput(false);
      for (let frame = 0; frame < 30; frame += 1) {
        await nextFrame();
      }
      const settled = deepestRowOverlap();

      const report = overlapSamples
        .map((sample) => `frame ${sample.frame}: ${sample.overlapPx.toFixed(1)}px (${sample.pair})`)
        .join("\n");

      expect(
        worstOverlapStreakFrames,
        `rows overlapped for ${worstOverlapStreakFrames} consecutive frames:\n${report}`,
      ).toBeLessThanOrEqual(MAX_TOLERATED_OVERLAP_STREAK_FRAMES);
      expect(
        settled.overlapPx,
        `rows still overlap after settling: ${settled.overlapPx.toFixed(1)}px (${settled.pair})`,
      ).toBeLessThanOrEqual(1);
    } finally {
      await screen.unmount();
      host.remove();
    }
  });
});
