import { describe, expect, it } from "vitest";
import type { WorkLogEntry } from "~/workLog";
import { workEntryDisplayParts, workEntryFailureMetaText } from "./TimelineWorkEntryRow";

function command(overrides: Partial<WorkLogEntry>): WorkLogEntry {
  return {
    id: "e1",
    createdAt: "2026-12-08T00:00:00.000Z",
    label: "Command",
    tone: "tool",
    itemType: "command_execution",
    command: "git status --short",
    activityKind: "tool.completed",
    ...overrides,
  } as WorkLogEntry;
}

const heading = (entry: WorkLogEntry) =>
  workEntryDisplayParts(entry, ((key: string) => key) as never).heading;

describe("a command row's verb follows how the call ended", () => {
  it("says Ran for a command that completed", () => {
    expect(heading(command({ toolStatus: "completed" }))).toBe("chat:ran");
  });

  it("never says Ran for a command the user declined", () => {
    expect(heading(command({ toolStatus: "cancelled", toolDeclined: true }))).toBe("chat:declined");
  });

  it("says Stopped for a command cancelled while it ran", () => {
    expect(heading(command({ toolStatus: "cancelled" }))).toBe("chat:stopped");
  });

  it("adds no failure meta to a declined command, only to a failed one", () => {
    expect(workEntryFailureMetaText(command({ toolStatus: "cancelled", toolDeclined: true }))).toBe(
      null,
    );
    expect(workEntryFailureMetaText(command({ toolStatus: "failed" }))).toBe("Failed");
  });
});
