import type { ProjectId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { Project } from "~/types";

import {
  quickChatSendOutcome,
  resolveQuickChatProjectId,
  shouldHideQuickChatOnEscape,
} from "./quickChat.logic";

const ALPHA = "project-alpha" as ProjectId;
const BETA = "project-beta" as ProjectId;
const CHATS = "project-chats" as ProjectId;
const NO_PATHS = { homeDir: null };

function makeProject(id: ProjectId, kind: Project["kind"] = "project"): Project {
  return {
    id,
    kind,
    name: id,
    remoteName: id,
    folderName: id,
    localName: null,
    cwd: `/workspace/${id}`,
    defaultModelSelection: null,
    expanded: false,
    scripts: [],
  };
}

const PROJECTS = [makeProject(ALPHA), makeProject(BETA), makeProject(CHATS, "chat")];

describe("resolveQuickChatProjectId", () => {
  it("starts in the project the user last worked in", () => {
    expect(
      resolveQuickChatProjectId({
        projects: PROJECTS,
        latestProjectId: BETA,
        lastActivityAt: new Map(),
        workspacePaths: NO_PATHS,
      }),
    ).toBe(BETA);
  });

  it("falls back to the most recently active ordinary project", () => {
    expect(
      resolveQuickChatProjectId({
        projects: PROJECTS,
        latestProjectId: CHATS,
        lastActivityAt: new Map([
          [ALPHA, "2026-12-01T10:00:00.000Z"],
          [BETA, "2026-12-08T10:00:00.000Z"],
          [CHATS, "2026-12-09T10:00:00.000Z"],
        ]),
        workspacePaths: NO_PATHS,
      }),
    ).toBe(BETA);
  });

  it("leaves the choice to Chats when there is no ordinary project", () => {
    expect(
      resolveQuickChatProjectId({
        projects: [makeProject(CHATS, "chat")],
        latestProjectId: CHATS,
        lastActivityAt: new Map(),
        workspacePaths: NO_PATHS,
      }),
    ).toBeNull();
  });
});

describe("quickChatSendOutcome", () => {
  it("opens the chat once it exists on the server", () => {
    expect(quickChatSendOutcome({ kind: "dispatched" })).toEqual({ kind: "open" });
    expect(quickChatSendOutcome({ kind: "open-thread", reason: "worktree-pending" })).toEqual({
      kind: "open",
    });
  });

  it("opens the chat instead of resending when the connection dropped mid-send", () => {
    expect(
      quickChatSendOutcome({ kind: "error", message: "timed out", outcomeUnknown: true }),
    ).toEqual({ kind: "open" });
  });

  it("keeps the prompt when nothing started", () => {
    expect(quickChatSendOutcome({ kind: "error", message: "Provider is signed out" })).toEqual({
      kind: "keep",
      message: "Provider is signed out",
    });
    expect(quickChatSendOutcome({ kind: "unavailable" })).toEqual({ kind: "keep", message: null });
  });
});

describe("shouldHideQuickChatOnEscape", () => {
  const escape = {
    key: "Escape",
    modifiers: false,
    defaultPrevented: false,
    isComposing: false,
    overlayOpen: false,
  };

  it("hides on a plain Escape", () => {
    expect(shouldHideQuickChatOnEscape(escape)).toBe(true);
  });

  it.each([
    ["another key", { key: "Enter" }],
    ["a modified Escape", { modifiers: true }],
    ["an Escape a control already handled", { defaultPrevented: true }],
    ["an Escape that ends IME composition", { isComposing: true }],
    ["an Escape that closes an open menu", { overlayOpen: true }],
  ])("stays open for %s", (_label, override) => {
    expect(shouldHideQuickChatOnEscape({ ...escape, ...override })).toBe(false);
  });
});
