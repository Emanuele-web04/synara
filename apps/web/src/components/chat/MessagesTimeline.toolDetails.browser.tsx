// FILE: MessagesTimeline.toolDetails.browser.tsx
// Purpose: Browser regressions for inline tool-call detail expand/collapse motion.
// Layer: Vitest browser tests

import "../../index.css";

import { MessageId, TurnId } from "@synara/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { deriveWorkLogToolDetails } from "../../lib/toolCallDetails";
import { WorkspaceFileOpenerContext } from "../../lib/workspaceFileOpener";
import { formatTimestamp } from "../../timestampFormat";
import { deriveTimelineEntries, type TimelineEntry } from "../../workLog";
import { MessagesTimeline } from "./MessagesTimeline";
import { TimelineWorkEntryRow } from "./TimelineWorkEntryRow";

function ToolDetailsTimeline({ entries }: { entries?: TimelineEntry[] }) {
  return (
    <MessagesTimeline
      hasMessages
      isWorking={entries !== undefined}
      activeTurnInProgress={entries !== undefined}
      activeTurnStartedAt={null}
      timelineEntries={
        entries ?? [
          {
            id: "entry-command-details",
            kind: "work",
            createdAt: "2026-03-17T19:12:28.000Z",
            entry: {
              id: "work-command-details",
              createdAt: "2026-03-17T19:12:28.000Z",
              label: "Ran command",
              tone: "tool",
              itemType: "command_execution",
              toolTitle: "Searched",
              command: `rg -n "toolDetails" apps/web/src`,
              toolDetails: {
                kind: "command",
                title: "Searched",
                command: `rg -n "toolDetails" apps/web/src`,
                output: {
                  stdout: "apps/web/src/session-logic.ts:55: toolDetails",
                },
              },
            },
          },
        ]
      }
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
  );
}

function LiveActivityTimeline({ nowMs }: { nowMs: number }) {
  return (
    <TimelineWorkEntryRow
      workEntry={{
        id: "work-live-activity",
        createdAt: "2026-03-17T19:12:28.000Z",
        label: "Bash",
        tone: "tool",
        itemType: "command_execution",
        toolTitle: "Running",
        command: "bun install",
        liveActivity: {
          state: "running_tool",
          label: "Running bun install",
          startedAt: new Date(nowMs - 134_000).toISOString(),
          lastActivityAt: new Date(nowMs - 2_000).toISOString(),
          detail: "Resolving packages",
          progress: 0.42,
          elapsedSeconds: 132,
        },
      }}
      chatMetaFontSizePx={12}
      textFontSizePx={13}
      density="compact"
      onImageExpand={() => {}}
      markdownCwd={undefined}
      timestampFormat="24-hour"
    />
  );
}

function createTimelineHost(): HTMLDivElement {
  const host = document.createElement("div");
  host.style.cssText = "display:flex;width:600px;height:520px;overflow:hidden;";
  document.body.append(host);
  return host;
}

const fileChangeRow = () =>
  document.querySelector<HTMLButtonElement>("[data-file-change-row='true']");

async function settleLayout(): Promise<void> {
  await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
  await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
}

describe("MessagesTimeline tool details", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("keeps Monitor notices compact and exposes multiline output only on disclosure", async () => {
    const screen = await render(
      <TimelineWorkEntryRow
        workEntry={{
          id: "monitor-ci-failure",
          createdAt: "2026-03-17T19:12:28.000Z",
          label: "Monitor · CI checks failed",
          detail: "Lint failed\nSecond diagnostic",
          tone: "error",
          monitorNotification: {
            taskId: "ci",
            name: "CI checks",
            outcome: "failed",
            output: "Lint failed\nSecond diagnostic",
          },
        }}
        chatMetaFontSizePx={18}
        textFontSizePx={22}
        markdownCwd={undefined}
        onImageExpand={() => {}}
        timestampFormat="locale"
      />,
    );
    const trigger = screen.getByRole("button", { name: "Monitor · CI checks failed" });
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => document.querySelector("[data-tool-details-inline]")).toBeNull();
    await trigger.click();
    await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText(/Lint failed\s+Second diagnostic/)).toBeVisible();
    await expect
      .element(screen.getByText(formatTimestamp("2026-03-17T19:12:28.000Z", "locale")))
      .toBeVisible();
    await trigger.click();
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps historical tool disclosures above the next request after late updates", async () => {
    const oldTurn = TurnId.makeUnsafe("old-tools");
    const newTurn = TurnId.makeUnsafe("current-tools");
    const entries = (late: boolean) =>
      deriveTimelineEntries(
        [
          {
            id: MessageId.makeUnsafe("old-user"),
            role: "user",
            text: "Earlier request",
            createdAt: "2026-09-07T00:00:00Z",
            streaming: false,
          },
          {
            id: MessageId.makeUnsafe("old-answer"),
            role: "assistant",
            turnId: oldTurn,
            text: "Earlier answer",
            createdAt: "2026-09-07T00:01:00Z",
            streaming: false,
          },
          {
            id: MessageId.makeUnsafe("current-user"),
            role: "user",
            text: "Current request",
            createdAt: "2026-09-07T00:02:00Z",
            streaming: false,
          },
          {
            id: MessageId.makeUnsafe("current-answer"),
            role: "assistant",
            turnId: newTurn,
            text: "Current answer",
            createdAt: "2026-09-07T00:02:01Z",
            streaming: true,
          },
        ],
        [],
        [
          ...Array.from({ length: 79 }, (_, index) => ({
            id: `earlier-tool-${index}`,
            turnId: oldTurn,
            tone: "tool" as const,
            label: "Earlier tool",
            createdAt: late ? "2026-09-07T00:03:00Z" : "2026-09-07T00:00:30Z",
          })),
          {
            id: "current-tool",
            turnId: newTurn,
            tone: "tool",
            label: "Current tool",
            // Running, so the working indicator below the request wears it.
            toolStatus: "running",
            createdAt: "2026-09-07T00:02:02Z",
          },
        ],
      );
    const host = createTimelineHost();
    const screen = await render(<ToolDetailsTimeline entries={entries(false)} />, {
      container: host,
    });
    try {
      await screen.rerender(<ToolDetailsTimeline entries={entries(true)} />);
      await settleLayout();
      const boundary = host.querySelector('[data-message-id="current-user"]')!;
      expect(boundary).not.toBeNull();
      const rows = [...host.querySelectorAll("[data-timeline-row-kind]")];
      const currentRows = rows.filter((row) =>
        Boolean(boundary.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING),
      );
      const currentText = currentRows.map((row) => row.textContent).join(" ");
      expect(currentText).toContain("Current tool");
      expect(currentText).not.toMatch(/Earlier tool|Show .* more/);
      const earlierRows = rows.filter((row) =>
        Boolean(boundary.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING),
      );
      expect(earlierRows.length).toBeGreaterThan(0);
      expect(earlierRows.some((row) => row.textContent?.includes("Earlier answer"))).toBe(true);
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("lists the MCP tools a Code Mode execute row ran", async () => {
    const screen = await render(
      <TimelineWorkEntryRow
        workEntry={{
          id: "work-code-mode",
          createdAt: "2026-12-11T09:00:00.000Z",
          label: "execute",
          tone: "tool",
          itemType: "dynamic_tool_call",
          toolName: "execute",
          toolTitle: "Searxng: Web Url Read",
          nestedToolCalls: [{ tool: "searxng.web_url_read", status: "completed" }],
        }}
        chatMetaFontSizePx={18}
        textFontSizePx={22}
        markdownCwd={undefined}
        onImageExpand={() => {}}
        timestampFormat="locale"
      />,
    );
    const trigger = screen.getByRole("button", { name: /Searxng: Web Url Read/ });
    await trigger.click();
    await expect.element(screen.getByText("Tool calls")).toBeVisible();
    await expect.element(screen.getByText("searxng.web_url_read")).toBeVisible();
  });

  it("opens and closes command details with the shared disclosure motion", async () => {
    const host = createTimelineHost();
    const screen = await render(<ToolDetailsTimeline />, { container: host });
    const originalRequestAnimationFrame = window.requestAnimationFrame;
    const originalCancelAnimationFrame = window.cancelAnimationFrame;
    const pendingFrames: Array<FrameRequestCallback | null> = [];

    try {
      const trigger = document.querySelector<HTMLButtonElement>(
        '[data-tool-detail-trigger="true"]',
      );
      expect(trigger).not.toBeNull();
      expect(trigger?.getAttribute("aria-expanded")).toBe("false");
      expect(document.querySelector("[data-tool-details-inline='true']")).toBeNull();

      window.requestAnimationFrame = (callback: FrameRequestCallback) => {
        pendingFrames.push(callback);
        return pendingFrames.length;
      };
      window.cancelAnimationFrame = (handle: number) => {
        pendingFrames[handle - 1] = null;
      };

      trigger?.click();

      await expect.poll(() => trigger?.getAttribute("aria-expanded")).toBe("true");
      await expect
        .poll(() => document.querySelector("[data-tool-details-inline='true']") !== null)
        .toBe(true);
      const openingHiddenRegion = document
        .querySelector("[data-tool-details-inline='true']")
        ?.closest("[aria-hidden='true']");
      expect(openingHiddenRegion).not.toBeNull();
      expect(openingHiddenRegion?.hasAttribute("inert")).toBe(true);

      const framesToFlush = pendingFrames.splice(0);
      expect(framesToFlush.some((frame) => frame !== null)).toBe(true);
      for (const frame of framesToFlush) {
        frame?.(performance.now());
      }
      window.requestAnimationFrame = originalRequestAnimationFrame;
      window.cancelAnimationFrame = originalCancelAnimationFrame;

      await expect
        .poll(
          () =>
            document
              .querySelector("[data-tool-details-inline='true']")
              ?.closest("[aria-hidden='true']") ?? null,
        )
        .toBeNull();
      expect(document.body.textContent ?? "").toContain(`rg -n "toolDetails" apps/web/src`);

      trigger?.click();

      await expect.poll(() => trigger?.getAttribute("aria-expanded")).toBe("false");
      expect(document.querySelector("[data-tool-details-inline='true']")).not.toBeNull();
      const closingHiddenRegion = document
        .querySelector("[data-tool-details-inline='true']")
        ?.closest("[aria-hidden='true']");
      expect(closingHiddenRegion).not.toBeNull();
      expect(closingHiddenRegion?.hasAttribute("inert")).toBe(true);

      await new Promise<void>((resolve) => {
        window.setTimeout(() => resolve(), 320);
      });
      await expect
        .poll(() => document.querySelector("[data-tool-details-inline='true']"))
        .toBeNull();
      await settleLayout();
    } finally {
      window.requestAnimationFrame = originalRequestAnimationFrame;
      window.cancelAnimationFrame = originalCancelAnimationFrame;
      await screen.unmount();
      host.remove();
      await settleLayout();
    }
  });

  it("keeps live activity compact and reveals technical metadata on demand", async () => {
    const host = createTimelineHost();
    const screen = await render(<LiveActivityTimeline nowMs={Date.now()} />, { container: host });

    try {
      // A running call reads like any tool call; timing waits in the details.
      const displayText = document.querySelector("[data-work-entry-display-text='true']");
      expect(displayText?.closest("p")?.textContent ?? "").toBe("Running bun install");
      expect(document.querySelector("[data-live-activity-meta='true']")).toBeNull();
      expect(document.body.textContent ?? "").not.toContain("Resolving packages");

      const trigger = document.querySelector<HTMLButtonElement>(
        '[data-tool-detail-trigger="true"]',
      );
      expect(trigger).not.toBeNull();
      trigger?.click();

      await expect.poll(() => document.body.textContent ?? "").toContain("Resolving packages");
      expect(document.body.textContent ?? "").toContain("Activity");
      expect(document.body.textContent ?? "").toContain("Running tool");
      expect(document.body.textContent ?? "").toMatch(/Elapsed\s*2m 1\ds/);
      expect(document.body.textContent ?? "").toContain("42%");
      for (const time of document.querySelectorAll<HTMLTimeElement>("time[datetime]")) {
        expect(time.textContent).toBe(formatTimestamp(time.dateTime, "24-hour"));
      }
    } finally {
      await screen.unmount();
      host.remove();
      await settleLayout();
    }
  });

  it("keeps agent activity as the primary action when live metadata is present", async () => {
    const onOpenAgentActivity = vi.fn();
    const nowMs = Date.now();
    const host = createTimelineHost();
    const screen = await render(
      <TimelineWorkEntryRow
        workEntry={{
          id: "agent-live-activity",
          createdAt: "2026-03-17T19:12:28.000Z",
          label: "Agent task",
          tone: "tool",
          itemType: "collab_agent_tool_call",
          detail: "Review the implementation",
          liveActivity: {
            state: "running_tool",
            label: "Agent task",
            startedAt: new Date(nowMs - 2_000).toISOString(),
            lastActivityAt: new Date(nowMs - 1_000).toISOString(),
          },
        }}
        chatMetaFontSizePx={12}
        textFontSizePx={13}
        density="compact"
        onImageExpand={() => {}}
        markdownCwd={undefined}
        onOpenAgentActivity={onOpenAgentActivity}
        timestampFormat="locale"
      />,
      { container: host },
    );

    try {
      expect(document.querySelector("[data-tool-detail-trigger='true']")).toBeNull();
      document.querySelector<HTMLButtonElement>("button")?.click();
      expect(onOpenAgentActivity).toHaveBeenCalledWith("agent-live-activity");
      expect(document.querySelector("[data-tool-details-inline='true']")).toBeNull();
      expect(document.body.textContent ?? "").toContain("Agent task");
      expect(document.body.textContent ?? "").toContain("Subagent working");
    } finally {
      await screen.unmount();
      host.remove();
      await settleLayout();
    }
  });

  it("opens the turn diff for activity-only file rows", async () => {
    const onOpenTurnDiff = vi.fn();
    const turnId = TurnId.makeUnsafe("turn-file-activity");
    const host = createTimelineHost();
    const screen = await render(
      <TimelineWorkEntryRow
        workEntry={{
          id: "file-live-activity",
          createdAt: "2026-03-17T19:12:28.000Z",
          label: "Edited file",
          tone: "tool",
          itemType: "file_change",
          changedFiles: ["src/app.ts"],
          liveActivity: {
            state: "completed",
            label: "Edited file",
            lastActivityAt: "2026-03-17T19:12:29.000Z",
          },
        }}
        chatMetaFontSizePx={12}
        textFontSizePx={13}
        density="compact"
        onImageExpand={() => {}}
        markdownCwd={undefined}
        turnId={turnId}
        onOpenTurnDiff={onOpenTurnDiff}
        timestampFormat="locale"
      />,
      { container: host },
    );

    try {
      const fileRow = document.querySelector<HTMLButtonElement>("[data-file-change-row='true']");
      expect(fileRow).not.toBeNull();
      fileRow?.click();
      expect(onOpenTurnDiff).toHaveBeenCalledWith(turnId, "src/app.ts");
      expect(document.querySelector("[data-tool-details-inline='true']")).toBeNull();
    } finally {
      await screen.unmount();
      host.remove();
      await settleLayout();
    }
  });

  it("shows an Antigravity edit's patch, or says the diff is unavailable", async () => {
    const path = "/work/app/bench.ts";
    const agyEditRow = (data: Record<string, unknown>) => {
      const toolDetails = deriveWorkLogToolDetails({
        label: "Edited",
        itemType: "file_change",
        changedFiles: [path],
        payload: {
          data: {
            toolCallId: "call-edit",
            kind: "edit",
            rawInput: { _toolName: "edit_file", Path: path },
            rawOutput: {},
            content: [{ type: "diff", path }],
            locations: [{ path }],
            ...data,
          },
        },
      });
      return (
        <TimelineWorkEntryRow
          workEntry={{
            id: "agy-edit",
            createdAt: "2026-03-17T19:12:28.000Z",
            label: "Edited",
            tone: "tool",
            itemType: "file_change",
            changedFiles: [path],
            ...(toolDetails ? { toolDetails } : {}),
          }}
          chatMetaFontSizePx={12}
          textFontSizePx={13}
          onImageExpand={() => {}}
          markdownCwd={undefined}
          timestampFormat="locale"
        />
      );
    };
    const patch = `--- ${path}\n+++ ${path}\n@@ -29,3 +29,3 @@\n line 29\n-line 30\n+line 30 changed\n line 31\n`;
    const host = createTimelineHost();
    const screen = await render(agyEditRow({ unifiedDiff: patch }), { container: host });
    try {
      expect(fileChangeRow()?.textContent).toMatch(/\+1.*-1|\+1.*−1/u);
      fileChangeRow()?.click();
      await expect.element(screen.getByText("@@ -29,3 +29,3 @@")).toBeVisible();
      await expect.element(screen.getByText("+line 30 changed")).toBeVisible();

      await screen.rerender(agyEditRow({ diffUnavailable: true }));
      if (fileChangeRow()?.getAttribute("aria-expanded") !== "true") fileChangeRow()?.click();
      await expect
        .element(screen.getByText("Diff unavailable: the edit could not be placed in the file."))
        .toBeVisible();
      expect(document.body.textContent).not.toContain("+line 30 changed");
    } finally {
      await screen.unmount();
      host.remove();
      await settleLayout();
    }
  });

  it("preserves the file-open action for activity-only read rows", async () => {
    const openFile = vi.fn(() => true);
    const host = createTimelineHost();
    const screen = await render(
      <WorkspaceFileOpenerContext.Provider value={{ openFile }}>
        <TimelineWorkEntryRow
          workEntry={{
            id: "read-live-activity",
            createdAt: "2026-03-17T19:12:28.000Z",
            label: "Read file",
            tone: "tool",
            requestKind: "file-read",
            detail: "src/app.ts",
            liveActivity: {
              state: "completed",
              label: "Read file",
              lastActivityAt: "2026-03-17T19:12:29.000Z",
            },
          }}
          chatMetaFontSizePx={12}
          textFontSizePx={13}
          density="compact"
          onImageExpand={() => {}}
          markdownCwd={undefined}
          timestampFormat="locale"
        />
      </WorkspaceFileOpenerContext.Provider>,
      { container: host },
    );

    try {
      expect(document.querySelector("[data-tool-detail-trigger='true']")).toBeNull();
      document.querySelector<HTMLButtonElement>("button")?.click();
      expect(openFile).toHaveBeenCalledWith("src/app.ts");
      expect(document.querySelector("[data-tool-details-inline='true']")).toBeNull();
      expect(document.body.textContent ?? "").toContain("Read file app.ts");
    } finally {
      await screen.unmount();
      host.remove();
      await settleLayout();
    }
  });
});
