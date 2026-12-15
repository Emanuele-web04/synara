import { defineConfig } from "vitest/config";

import { createPinnedShardSequencer } from "../../vitest.shards";
import stableConfig from "./vitest.browser.stable.config";

const chatViewFile = "src/components/ChatView.browser.tsx";
const { testNamePattern, ...stableTestConfig } = stableConfig.test!;
const stablePattern = testNamePattern as RegExp;
// Complementary groups keep every stable ChatView case in exactly one project.
// The final fallback also owns unknown future stable cases instead of silently skipping them.
// Keep pane/follow cases and workspace tab navigation with their related projects.
const followPattern =
  "(?:restores streaming follow|anchor|scroll|tool|detached (?:reading|transcript)|\\bpanes?\\b|split widths|split collapses)";
const tabNavigationPattern =
  "(?:pending editor chat tab switch|horizontal tabs|Cmd/Ctrl\\+W yields to the editor surface)";
const projectPattern = `(?:project|worktree|Space|approval|preserves three answers|queued|queue|sidebar|handoff|${tabNavigationPattern})`;

// Each full test name maps to one remainder, and each remainder has one
// owner. Group smaller buckets by measured time without pinning test names.
// The project slice counts match the workflow matrix (see .github/CI.md).
export const CHAT_SLICE_COUNTS = {
  "chat-follow": 2,
  "chat-projects": 3,
  "chat-workflows": 3,
} as const;
type ChatProject = keyof typeof CHAT_SLICE_COUNTS;
const sliceByRemainder: Record<ChatProject, readonly number[]> = {
  "chat-follow": [1, 2, 2, 1],
  "chat-projects": [1, 2, 3],
  "chat-workflows": [1, 2, 3, 3, 1, 2, 3, 2, 1],
};

// Keep EventRouter on shard 9 and move lighter neighbors to spare capacity.
const componentSequencer = createPinnedShardSequencer({
  10: {
    "src/components/chat/group/GroupSettingsDialog.browser.tsx": 10,
    "src/components/SafariAccessOnboarding.browser.tsx": 10,
    "src/components/settings/SyncKeyPairingPanel.browser.tsx": 10,
    "src/components/useRouteSpaceSync.browser.tsx": 10,
    "src/components/canvas/editor/CanvasAgentReveal.browser.tsx": 3,
    "src/components/canvas/editor/CanvasCamera.browser.tsx": 10,
    "src/components/chat/project/ProjectPanel.browser.tsx": 10,
    "src/components/SidebarSearchPalette.browser.tsx": 10,
    "src/components/canvas/CanvasDockPane.browser.tsx": 7,
    "src/lib/contextMenuFallback.browser.ts": 2,
    "src/components/mates/thread/ApprovalCard.browser.tsx": 8,
  },
});

function sliceCondition(project: ChatProject): string {
  const slice = process.env.VITEST_BROWSER_CHAT_SLICE;
  if (slice === undefined || slice === "") return "";
  const match = /^([1-9])\/([1-9])$/.exec(slice);
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (!match || index > count || !Object.values(CHAT_SLICE_COUNTS).some((n) => n === count))
    throw new Error(`Invalid VITEST_BROWSER_CHAT_SLICE: ${slice}`);
  // Vitest also resolves unselected projects with different slice counts.
  if (count !== CHAT_SLICE_COUNTS[project]) return "";
  const owners = sliceByRemainder[project];
  const endings = owners.flatMap((owner, remainder) =>
    owner === index ? [`[\\s\\S]{${remainder}}`] : [],
  );
  return `(?=(?:[\\s\\S]{${owners.length}})*(?:${endings.join("|")})$)`;
}

export default defineConfig({
  ...stableConfig,
  // Separate Vite's optimizer and Vitest results when two processes share a runner.
  cacheDir: process.env.VITEST_BROWSER_CACHE_DIR ?? stableConfig.cacheDir,
  test: {
    // A root testNamePattern overrides project patterns at runtime in Vitest.
    // Keep the quarantine in each project so the ChatView split also applies.
    ...stableTestConfig,
    sequence: { sequencer: componentSequencer },
    // Project inheritance concatenates include arrays. Give each project sole
    // ownership of its files instead of inheriting the full browser glob set.
    include: [],
    projects: [
      {
        extends: true,
        test: {
          name: "chat-follow",
          include: [chatViewFile],
          testNamePattern: new RegExp(
            `${stablePattern.source}(?=.*${followPattern})${sliceCondition("chat-follow")}`,
          ),
        },
      },
      {
        extends: true,
        test: {
          name: "chat-projects",
          include: [chatViewFile],
          testNamePattern: new RegExp(
            `${stablePattern.source}(?!.*${followPattern})(?=.*${projectPattern})${sliceCondition("chat-projects")}`,
          ),
        },
      },
      {
        extends: true,
        test: {
          name: "chat-workflows",
          include: [chatViewFile],
          testNamePattern: new RegExp(
            `${stablePattern.source}(?!.*${followPattern})(?!.*${projectPattern})${sliceCondition("chat-workflows")}`,
          ),
        },
      },
      {
        extends: true,
        test: {
          name: "components",
          include: stableTestConfig.include!,
          exclude: [chatViewFile],
          testNamePattern: stablePattern,
        },
      },
    ],
  },
});
