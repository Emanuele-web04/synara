// A draft prewarm is derived from server state alone; the client only names the
// project, the model and the runtime mode.
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ThreadId,
  type ModelSelection,
  type OrchestrationProjectShell,
  type ServerSettings,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { draftSessionStartInput } from "./draftSessionPrewarm.ts";

const THREAD_ID = ThreadId.makeUnsafe("draft-thread");
const MODEL = { provider: "claudeAgent", model: "claude-opus-5-5" } as ModelSelection;
const project = (overrides: Partial<OrchestrationProjectShell> = {}) =>
  ({
    id: ProjectId.makeUnsafe("project-1"),
    kind: "project",
    title: "Project",
    workspaceRoot: "/repo/project",
    defaultModelSelection: null,
    scripts: [],
    isPinned: false,
    spaceId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  }) as OrchestrationProjectShell;
const derive = (
  overrides: {
    readonly settings?: ServerSettings;
    readonly project?: OrchestrationProjectShell | undefined;
    readonly modelSelection?: ModelSelection;
  } = {},
) =>
  draftSessionStartInput({
    threadId: THREAD_ID,
    draft: {
      projectId: ProjectId.makeUnsafe("project-1"),
      modelSelection: overrides.modelSelection ?? MODEL,
      runtimeMode: "full-access",
    },
    settings: overrides.settings ?? DEFAULT_SERVER_SETTINGS,
    project: "project" in overrides ? overrides.project : project(),
  });

describe("draftSessionStartInput", () => {
  it("runs in the project folder with the computer tools off", () => {
    expect(derive()).toMatchObject({
      threadId: THREAD_ID,
      provider: "claudeAgent",
      providerInstanceId: "claudeAgent",
      cwd: "/repo/project",
      runtimeMode: "full-access",
      enableComputerControl: false,
      modelSelection: { provider: "claudeAgent", model: "claude-opus-5-5" },
    });
    expect(derive()).not.toHaveProperty("resumeCursor");
  });

  it("prewarms nothing for a project the server does not know", () => {
    expect(derive({ project: undefined })).toBeUndefined();
  });

  it("prewarms nothing for a disabled provider", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providers: {
        ...DEFAULT_SERVER_SETTINGS.providers,
        claudeAgent: { ...DEFAULT_SERVER_SETTINGS.providers.claudeAgent, enabled: false },
      },
    };
    expect(derive({ settings })).toBeUndefined();
  });

  it("prewarms nothing for an account that does not exist", () => {
    expect(
      derive({ modelSelection: { ...MODEL, instanceId: "claude_missing" } as ModelSelection }),
    ).toBeUndefined();
  });
});
