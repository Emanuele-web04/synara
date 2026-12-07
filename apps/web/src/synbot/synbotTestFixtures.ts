// FILE: synbotTestFixtures.ts
// Purpose: One complete bot and one complete bot task for SynBot tests; a test overrides only
//          the fields it is about.
// Layer: SynBot test support
// Exports: makeBot, makeBotTask

import { ProjectId, ThreadId, type Bot, type HubWorkItem } from "@synara/contracts";

const AT = "2026-11-05T00:00:00.000Z";

export const makeBot = (overrides: Partial<Bot> = {}): Bot => ({
  id: ProjectId.makeUnsafe("bot-a"),
  kind: "bot",
  name: "Frontend",
  role: "UI",
  mascot: { shape: "clover", color: "#2fb36b" },
  instructions: "",
  scope: { projects: "all", paths: [] },
  modelSelection: { provider: "codex", model: "gpt-6-luna" } as Bot["modelSelection"],
  autonomy: "auto",
  pinnedSkills: [],
  pinned: false,
  threadId: ThreadId.makeUnsafe("thread-a"),
  status: "idle",
  revision: 1,
  createdAt: AT,
  updatedAt: AT,
  ...overrides,
});

export const makeBotTask = (overrides: Partial<HubWorkItem> = {}): HubWorkItem => ({
  id: "w1",
  sourceThreadId: ThreadId.makeUnsafe("thread-a"),
  sourceMessageId: null,
  title: "Fix the button",
  workerThreadId: null,
  state: "working",
  queueReason: null,
  resultSummary: null,
  progress: null,
  revision: 1,
  createdAt: AT,
  updatedAt: AT,
  ...overrides,
});
