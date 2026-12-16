import { describe, expect, it } from "vitest";

import { t } from "../i18n";
import type { WorkLogEntry } from "../session-logic";
import { describeIslandWork } from "./describeIslandWork";

const AT = "2026-12-16T08:00:00.000Z";
const FORMAT = {
  timestampFormat: "24-hour",
  locale: "en-US",
  nowMs: Date.parse(AT) + 5_000,
} as const;

function entry(extra: Partial<WorkLogEntry>): WorkLogEntry {
  return { id: "w-1", createdAt: AT, label: "Tool", tone: "tool", ...extra };
}

const open = (work: WorkLogEntry) => describeIslandWork(work, t, FORMAT)[0]?.details?.();

describe("describeIslandWork", () => {
  it("opens a command on its transcript and exit code", () => {
    expect(
      open(
        entry({
          itemType: "command_execution",
          command: "ls",
          toolDetails: {
            kind: "command",
            title: "ls",
            command: "ls",
            output: { stdout: "a.ts\n", stderr: "warn", exitCode: 1, truncated: true },
          },
        }),
      ),
    ).toEqual([
      {
        format: "code",
        text: "$ ls\n\na.ts\n\nwarn",
        badge: "Exit code 1",
        warning: "Truncated",
      },
    ]);
  });

  it("opens every edited file on the change behind it", () => {
    const lines = describeIslandWork(
      entry({
        itemType: "file_change",
        changedFiles: ["src/a.ts", "src/b.ts"],
        toolDetails: {
          kind: "file-change",
          title: "Edit",
          files: ["src/a.ts", "src/b.ts"],
          diff: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-x\n+y",
        },
      }),
      t,
      FORMAT,
    );
    expect(lines.map((line) => line.text)).toEqual(["Edited a.ts", "Edited b.ts"]);
    for (const line of lines) {
      expect(line.details?.().map((block) => [block.format, block.title])).toEqual([
        ["files", "Files"],
        ["diff", "Diff"],
      ]);
    }
  });

  it("counts changed lines from a whole patch, never from a cut one", () => {
    const edit = (truncated: boolean) =>
      describeIslandWork(
        entry({
          itemType: "file_change",
          changedFiles: ["/work/a.ts"],
          toolDetails: {
            kind: "file-change",
            title: "Edit",
            diff: "--- /work/a.ts\n+++ /work/a.ts\n@@ -1,1 +1,2 @@\n-x\n+y\n+z",
            ...(truncated ? { output: { truncated } } : {}),
          },
        }),
        t,
        FORMAT,
      )[0];
    expect(edit(false)).toMatchObject({ added: 2, removed: 1 });
    expect(edit(true)).toMatchObject({ added: 0, removed: 0 });
    expect(
      edit(true)
        ?.details?.()
        .map((block) => block.text),
    ).toContain("Truncated");
  });

  it("labels split output and puts the exit code under the last block", () => {
    expect(
      open(
        entry({
          toolName: "custom",
          toolDetails: {
            kind: "command",
            title: "custom",
            output: { stdout: "out", stderr: "err", exitCode: 2 },
          },
        }),
      ),
    ).toEqual([
      { format: "code", title: "Output", header: "Stdout", text: "out" },
      { format: "code", header: "Stderr", tone: "error", text: "err", badge: "Exit code 2" },
    ]);
  });

  it("shows how long a running call has been going", () => {
    const blocks = open(
      entry({
        toolStatus: "running",
        liveActivity: {
          state: "running_tool",
          label: "Running",
          startedAt: AT,
          lastActivityAt: AT,
        },
      }),
    );
    expect(blocks?.[0]).toMatchObject({ format: "fields", title: "Activity" });
    expect(blocks?.[0]?.text.split("\n")).toContain("Elapsed\t5s");
  });

  it("never opens what the app draws as a card", () => {
    const toolDetails = { kind: "command" as const, title: "x", command: "x" };
    for (const card of [
      { automation: { id: "a-1", name: "Nightly", cadenceLabel: "Daily" } },
      { connectorProposalId: "p-1" },
    ] satisfies Partial<WorkLogEntry>[]) {
      expect(
        describeIslandWork(entry({ toolName: "custom", toolDetails, ...card }), t, FORMAT)[0],
      ).not.toHaveProperty("details");
    }
  });

  it("leaves a call with nothing more to show closed for good", () => {
    expect(describeIslandWork(entry({ toolName: "custom" }), t, FORMAT)[0]).not.toHaveProperty(
      "details",
    );
  });
});
