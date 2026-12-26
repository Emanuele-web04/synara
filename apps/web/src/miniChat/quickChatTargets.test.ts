import { describe, expect, it } from "vitest";

import type { Mate, SpaceId, ThreadId } from "@synara/contracts";

import type { ThreadStatusPill } from "../components/Sidebar.logic";
import { groupQuickChatTargets, quickChatNeedsYou, type QuickChatThread } from "./quickChatTargets";

const PROJECTS: Record<string, unknown> = Object.fromEntries(
  [{ name: "Synara" }, { name: "Website", spaceId: "work" }, { name: "Launch", kind: "group" }].map(
    (project) => [project.name, { id: project.name, ...project }],
  ),
);

const chat = (
  title: string,
  extra: {
    status?: ThreadStatusPill["label"];
    project?: string;
    place?: string;
    at?: string;
    pinned?: boolean;
  } = {},
) =>
  ({
    summary: {
      id: title,
      title,
      projectId: extra.project ?? "Synara",
      modelSelection: { provider: "codex" },
      createdAt: "2026-12-01T00:00:00.000Z",
      latestHumanMessageAt: extra.at ?? "2026-12-01T00:00:00.000Z",
    },
    status: extra.status ? { label: extra.status } : null,
    pinned: extra.pinned ?? false,
    project: PROJECTS[extra.project ?? "Synara"],
    projectName: extra.project ?? "Synara",
    placeName: extra.place ?? "",
  }) as unknown as QuickChatThread;

const mate = (name: string, extra: Partial<Mate> = {}) =>
  ({
    id: name,
    name,
    role: "Helper",
    kind: "mate",
    pinned: false,
    status: "idle",
    threadId: `t-${name}`,
    ...extra,
  }) as Mate;

function list(input: {
  threads?: QuickChatThread[];
  mates?: Mate[];
  query?: string;
  current?: string;
  space?: string | null;
}) {
  const groups = groupQuickChatTargets({
    threads: input.threads ?? [],
    mates: input.mates ?? [],
    currentThreadId: (input.current ?? "a draft") as ThreadId,
    query: input.query ?? "",
    spaceId: input.space as SpaceId | null | undefined,
    newChatLabel: "New chat",
  });
  return Object.fromEntries(
    groups.map(({ targets, ...group }) => [
      group.kind === "project" ? group.project.name : group.kind,
      targets.map((target) =>
        target.kind === "new"
          ? "New chat"
          : target.kind === "mate"
            ? target.mate.name
            : target.thread.summary.title,
      ),
    ]),
  );
}

describe("groupQuickChatTargets", () => {
  it("shows pinned chats, then each project with what needs you first", () => {
    const shown = list({
      threads: [
        chat("Done", { status: "Completed", project: "Website", place: "Work" }),
        chat("Older", { at: "2026-12-02T00:00:00.000Z" }),
        chat("Busy", { status: "Working" }),
        chat("Newer", { at: "2026-12-03T00:00:00.000Z" }),
        chat("Asks", { status: "Pending Approval", project: "Website", place: "Work" }),
        chat("Kept", { pinned: true }),
      ],
      mates: [mate("SynMate", { kind: "main" })],
    });
    expect(Object.entries(shown)).toEqual([
      ["new", ["New chat"]],
      ["pinned", ["Kept"]],
      ["Website", ["Asks", "Done"]],
      ["Synara", ["Busy", "Newer", "Older"]],
    ]);
  });

  it("leaves out the chat that is already open", () => {
    expect(list({ threads: [chat("Open"), chat("Other")], current: "Open" })["Synara"]).toEqual([
      "Other",
    ]);
  });

  it("shows one Space's projects, with the hubs and pinned chats of all of them", () => {
    const threads = [
      chat("Loose"),
      chat("Page", { project: "Website" }),
      chat("Plan", { project: "Launch" }),
      chat("Kept", { project: "Website", pinned: true }),
    ];
    expect(Object.keys(list({ threads, space: "work" }))).toEqual([
      "new",
      "pinned",
      "Website",
      "Launch",
    ]);
    expect(Object.keys(list({ threads, space: null }))).toEqual([
      "new",
      "pinned",
      "Synara",
      "Launch",
    ]);
    expect(list({ threads, space: null, query: "page" }).chats).toEqual(["Page"]);
  });

  it("knows when a chat waits for an answer", () => {
    expect(quickChatNeedsYou([chat("Busy", { status: "Working" })])).toBe(false);
    expect(quickChatNeedsYou([chat("Asks", { status: "Awaiting Input" })])).toBe(true);
  });

  it("finds chats by project, Space or hub, and by words from more than one of them", () => {
    const threads = [
      chat("Lead", { project: "Website", place: "Work" }),
      chat("Plan", { project: "Launch", place: "Hub" }),
      chat("Notes"),
    ];
    expect(list({ threads, query: "website" }).chats).toEqual(["Lead"]);
    expect(list({ threads, query: "work" }).chats).toEqual(["Lead"]);
    expect(list({ threads, query: "hub" }).chats).toEqual(["Plan"]);
    expect(list({ threads, query: "lead website" }).chats).toEqual(["Lead"]);
  });

  it("puts title matches before project matches, and active ones first within each", () => {
    const threads = [
      chat("Fix colors", { project: "Website", status: "Working" }),
      chat("Website numbers"),
      chat("Website replies", { status: "Working" }),
    ];
    expect(list({ threads, query: "website" }).chats).toEqual([
      "Website replies",
      "Website numbers",
      "Fix colors",
    ]);
  });

  it("finds a mate by name and a new chat by its label", () => {
    const mates = [mate("Piper")];
    expect(list({ mates, query: "pip" })).toEqual({ mates: ["Piper"] });
    expect(list({ mates, query: "new" })).toEqual({ new: ["New chat"] });
  });

  it("uses a mate's role only when no chat matches", () => {
    const mates = [mate("SynMate", { role: "Routes work" })];
    expect(list({ mates, query: "work" })).toEqual({ mates: ["SynMate"] });
    expect(list({ mates, threads: [chat("Work plan")], query: "work" })).toEqual({
      chats: ["Work plan"],
    });
  });
});
