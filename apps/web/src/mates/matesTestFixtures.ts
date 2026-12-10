// FILE: matesTestFixtures.ts
// Purpose: One complete mate and one complete mate task for SynMate tests; a test overrides only
//          the fields it is about.
// Layer: SynMate test support
// Exports: makeMate, makeMateTask

import { ProjectId, ThreadId, type Mate, type HubWorkItem } from "@synara/contracts";

const AT = "2026-11-05T00:00:00.000Z";

export const makeMate = (overrides: Partial<Mate> = {}): Mate => ({
  id: ProjectId.makeUnsafe("mate-a"),
  kind: "mate",
  name: "Frontend",
  role: "UI",
  mascot: { shape: "clover", color: "#2fb36b" },
  instructions: "",
  scope: { projects: "all", paths: [] },
  modelSelection: { provider: "codex", model: "gpt-6-luna" } as Mate["modelSelection"],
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

export const makeMateTask = (overrides: Partial<HubWorkItem> = {}): HubWorkItem => ({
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
