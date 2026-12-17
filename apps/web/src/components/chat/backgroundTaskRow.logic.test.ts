import { describe, expect, it } from "vitest";

import { backgroundTaskSubject, describeBackgroundTaskStatus } from "./backgroundTaskRow.logic";

const task = (
  status: "running" | "finished" | "failed" | "stopped",
  overrides: { completedAt?: string | null; exitCode?: number | null } = {},
) => ({
  status,
  startedAt: "2026-10-10T00:09:57.000Z",
  completedAt:
    overrides.completedAt !== undefined
      ? overrides.completedAt
      : status === "running"
        ? null
        : "2026-10-10T00:10:17.000Z",
  exitCode: overrides.exitCode ?? null,
});

describe("backgroundTaskSubject", () => {
  it("names the command, then the description, then the kind of work", () => {
    expect(
      backgroundTaskSubject({ command: "/bin/zsh -lc 'bun run dev'", description: "Server" }),
    ).toBe("bun run dev");
    expect(backgroundTaskSubject({ command: null, description: "Server" })).toBe("Server");
    expect(backgroundTaskSubject({ command: null, description: null })).toBe("Background task");
  });
});

describe("describeBackgroundTaskStatus", () => {
  it("walks one row through its lifecycle", () => {
    expect(describeBackgroundTaskStatus(task("running"), "2026-10-10T00:10:09.000Z")).toEqual({
      status: "running",
      label: "running",
      elapsed: "12s",
    });
    expect(describeBackgroundTaskStatus(task("finished"), "2026-10-10T00:11:00.000Z")).toEqual({
      status: "finished",
      label: "finished",
      elapsed: "20s",
    });
    expect(
      describeBackgroundTaskStatus(task("failed", { exitCode: 1 }), "2026-10-10T00:11:00.000Z")
        .label,
    ).toBe("failed · exit 1");
    expect(describeBackgroundTaskStatus(task("failed"), "2026-10-10T00:11:00.000Z").label).toBe(
      "failed",
    );
    expect(describeBackgroundTaskStatus(task("stopped"), "2026-10-10T00:11:00.000Z").label).toBe(
      "stopped",
    );
  });
});
