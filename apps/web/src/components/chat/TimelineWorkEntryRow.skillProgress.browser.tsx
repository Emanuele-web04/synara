// FILE: TimelineWorkEntryRow.skillProgress.browser.tsx
// Purpose: A running Skill call that forked a subagent (e.g. /code-review)
// shows that subagent's step count and latest command on its row and on the
// working indicator's live line, so a long run reads as working; settled or
// inline Skill rows show nothing extra.
// Layer: Vitest browser tests (the row reads the live store, which a
// server render would not see)

import "../../index.css";

import { ThreadId } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { useStore } from "../../store";
import { makeActivity, makeState, makeThread } from "../../storeTestFixtures";
import type { WorkLogEntry } from "../../workLog";
import { TimelineWorkEntryRow } from "./TimelineWorkEntryRow";
import { LiveToolCallLine } from "./ToolCallGroupSummaryRow";

const PARENT_THREAD_ID = ThreadId.makeUnsafe("parent-thread");
const NESTED_LAUNCHER_ID = ThreadId.makeUnsafe("subagent:parent-thread:outer");
const HUB_WORKER_ID = ThreadId.makeUnsafe("hub-worker");
const TOOL_CALL_ID = "toolu_skill";

function skillEntry(activityKind: "tool.updated" | "tool.completed"): WorkLogEntry {
  return {
    id: "skill-row",
    createdAt: new Date(0).toISOString(),
    label: "Skill",
    toolTitle: "Skill",
    toolName: "Skill",
    toolCallId: TOOL_CALL_ID,
    itemType: "dynamic_tool_call",
    detail: 'Skill: {"skill":"code-review","args":"high 2505"}',
    tone: "tool",
    activityKind,
  };
}

function seedChildCommands(
  commands: ReadonlyArray<string>,
  launcherId = PARENT_THREAD_ID,
  rootThreadId = launcherId,
  sourceThreadId = launcherId,
) {
  const activities = commands.map((command, index) =>
    makeActivity({
      id: `child-${index}`,
      turnId: "child-turn",
      createdAt: new Date(1_000 * (index + 1)).toISOString(),
      kind: "item.completed",
      payload: {
        itemType: "command_execution",
        data: { toolCallId: `child-tool-${index}`, command },
      },
    }),
  );
  const child = makeState(
    makeThread({
      id: ThreadId.makeUnsafe(`subagent:${rootThreadId}:${TOOL_CALL_ID}`),
      parentThreadId: rootThreadId,
      sourceThreadId,
      creationSource: "provider_native",
      activities,
    }),
  );
  useStore.setState((state) => ({
    threadShellById: { ...state.threadShellById, ...child.threadShellById },
    activityIdsByThreadId: { ...state.activityIdsByThreadId, ...child.activityIdsByThreadId },
    activityByThreadId: { ...state.activityByThreadId, ...child.activityByThreadId },
  }));
}

function mountRow(workEntry: WorkLogEntry, threadId = PARENT_THREAD_ID) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <TimelineWorkEntryRow
        workEntry={workEntry}
        chatMetaFontSizePx={12}
        markdownCwd={undefined}
        threadId={threadId}
        onImageExpand={() => undefined}
        timestampFormat="locale"
      />
    </QueryClientProvider>,
  );
}

async function renderRow(workEntry: WorkLogEntry): Promise<string> {
  const screen = await mountRow(workEntry);
  const markup = screen.container.innerHTML;
  await screen.unmount();
  return markup;
}

describe("TimelineWorkEntryRow skill subagent progress", () => {
  beforeEach(() => {
    useStore.setState(useStore.getInitialState(), true);
  });
  afterEach(() => {
    useStore.setState(useStore.getInitialState(), true);
  });

  it("shows the forked subagent's step count and latest command while running", async () => {
    seedChildCommands(["gh pr diff 2505", "grep -n foo src/a.ts"]);

    const markup = await renderRow(skillEntry("tool.updated"));

    expect(markup).toContain('data-skill-subagent-progress="true"');
    expect(markup).toContain("2 steps");
    expect(markup).toContain("grep -n foo src/a.ts");
  });

  it.each([
    {
      scenario: "a nested native subagent",
      launcherId: NESTED_LAUNCHER_ID,
      rootThreadId: PARENT_THREAD_ID,
      creationSource: "provider_native",
    },
    {
      scenario: "a Hub worker with its own provider runtime",
      launcherId: HUB_WORKER_ID,
      rootThreadId: HUB_WORKER_ID,
      creationSource: "synara_mcp",
    },
  ] as const)(
    "tracks live Skill progress from $scenario",
    async ({ launcherId, rootThreadId, creationSource }) => {
      useStore.setState(
        makeState(makeThread({ id: launcherId, parentThreadId: PARENT_THREAD_ID, creationSource })),
      );
      const screen = await mountRow(skillEntry("tool.updated"), launcherId);
      try {
        expect(screen.container.querySelector("[data-skill-subagent-progress]")).toBeNull();
        seedChildCommands(["read nested config"], launcherId, rootThreadId, rootThreadId);
        await expect
          .element(screen.getByText(/1 step · read nested config/), { timeout: 3500 })
          .toBeVisible();
        seedChildCommands(["read nested config", "search nested tests"], launcherId, rootThreadId);
        await expect
          .element(screen.getByText(/2 steps · search nested tests/), { timeout: 3500 })
          .toBeVisible();
      } finally {
        await screen.unmount();
      }
    },
  );

  it("adds nothing once the Skill call has settled", async () => {
    seedChildCommands(["gh pr diff 2505"]);

    expect(await renderRow(skillEntry("tool.completed"))).not.toContain(
      "data-skill-subagent-progress",
    );
  });

  it("adds nothing for a Skill that ran inline without a subagent", async () => {
    expect(await renderRow(skillEntry("tool.updated"))).not.toContain(
      "data-skill-subagent-progress",
    );
  });

  it("shows the same progress on the working indicator's live line", async () => {
    seedChildCommands(["gh pr diff 2505", "grep -n foo src/a.ts", "sed -n 1,40p src/b.ts"]);

    const screen = await render(
      <LiveToolCallLine
        entry={skillEntry("tool.updated")}
        failed={false}
        threadId={PARENT_THREAD_ID}
      />,
    );
    const markup = screen.container.innerHTML;
    await screen.unmount();

    expect(markup).toContain('data-skill-subagent-progress="true"');
    expect(markup).toContain("3 steps");
    expect(markup).toContain("sed -n 1,40p src/b.ts");
  });
});
