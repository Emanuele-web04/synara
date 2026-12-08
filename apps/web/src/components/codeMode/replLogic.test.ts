import { describe, expect, it } from "vitest";

import type { CodeModeRun } from "@synara/contracts";

import type { ReplHistoryEntry } from "./replLogic";
import {
  applyIndent,
  canCancel,
  canResume,
  describeRunStatus,
  formatLogLine,
  formatValue,
  isHistoryShortcut,
  isRunShortcut,
  parseHistory,
  pendingApproval,
  readHistory,
  recordHistory,
  REPL_HISTORY_LIMIT,
  REPL_HISTORY_STORAGE_KEY,
  summarizeCode,
  writeHistory,
} from "./replLogic";

const run = (overrides: Partial<CodeModeRun>): CodeModeRun => ({
  id: "run_1",
  threadId: null,
  title: null,
  code: "return 1",
  status: "running",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: null,
  value: null,
  error: null,
  logs: [],
  pendingHostCall: null,
  approvals: [],
  resumable: false,
  interruptedHostCall: null,
  ...overrides,
});

function memoryStorage(): {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
} {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
}

describe("repl history", () => {
  it("keeps the newest program first and does not repeat one", () => {
    let history = recordHistory([], { code: "first()", runId: "run_1", at: "at-01" });
    history = recordHistory(history, { code: "second()", runId: "run_2", at: "at-02" });
    history = recordHistory(history, { code: "first()", runId: "run_3", at: "at-03" });
    expect(history.map((entry) => entry.code)).toEqual(["first()", "second()"]);
    expect(history[0]?.runId).toBe("run_3");
  });

  it("ignores blank programs and caps the list", () => {
    expect(recordHistory([], { code: "   ", runId: null, at: "at-00" })).toEqual([]);
    let history: ReadonlyArray<ReplHistoryEntry> = [];
    for (let index = 0; index < REPL_HISTORY_LIMIT + 5; index += 1) {
      history = recordHistory(history, { code: `return ${index}`, runId: null, at: `t${index}` });
    }
    expect(history).toHaveLength(REPL_HISTORY_LIMIT);
    expect(history[0]?.code).toBe(`return ${REPL_HISTORY_LIMIT + 4}`);
  });

  it("survives malformed storage instead of throwing into the render", () => {
    expect(parseHistory("{not json")).toEqual([]);
    expect(parseHistory(JSON.stringify({ code: "x" }))).toEqual([]);
    expect(readHistory({ getItem: () => "{bad", setItem: () => {} })).toEqual([]);
    expect(readHistory(null)).toEqual([]);
  });

  it("round-trips through storage under one key", () => {
    const storage = memoryStorage();
    const history = recordHistory([], { code: "return 1", runId: "run_1", at: "at-01" });
    writeHistory(storage, history);
    expect(storage.getItem(REPL_HISTORY_STORAGE_KEY)).toContain("return 1");
    expect(readHistory(storage)).toEqual(history);
  });
});

describe("repl keys", () => {
  it("runs on Cmd/Ctrl+Enter and nothing else", () => {
    expect(isRunShortcut({ key: "Enter", metaKey: true, ctrlKey: false, shiftKey: false })).toBe(
      true,
    );
    expect(isRunShortcut({ key: "Enter", metaKey: false, ctrlKey: true, shiftKey: false })).toBe(
      true,
    );
    expect(isRunShortcut({ key: "Enter", metaKey: false, ctrlKey: false, shiftKey: false })).toBe(
      false,
    );
  });

  it("recalls history only at the edges of the editor", () => {
    expect(
      isHistoryShortcut(
        { key: "ArrowUp", metaKey: false, ctrlKey: false },
        { atStart: true, atEnd: false },
      ),
    ).toBe("previous");
    expect(
      isHistoryShortcut(
        { key: "ArrowUp", metaKey: false, ctrlKey: false },
        { atStart: false, atEnd: true },
      ),
    ).toBeNull();
    expect(
      isHistoryShortcut(
        { key: "ArrowDown", metaKey: false, ctrlKey: false },
        { atStart: false, atEnd: true },
      ),
    ).toBe("next");
    expect(
      isHistoryShortcut(
        { key: "ArrowUp", metaKey: true, ctrlKey: false },
        { atStart: true, atEnd: true },
      ),
    ).toBeNull();
  });

  it("indents and outdents every selected line", () => {
    const indented = applyIndent("a\nb", 0, 3, "indent");
    expect(indented.value).toBe("  a\n  b");
    expect(indented.selectionEnd).toBe(7);
    const outdented = applyIndent("  a\n  b", 0, 7, "outdent");
    expect(outdented.value).toBe("a\nb");
  });
});

describe("repl rendering", () => {
  it("names the status a person reads", () => {
    expect(describeRunStatus(run({ status: "running" }))).toBe("Running");
    expect(
      describeRunStatus(
        run({
          status: "waiting",
          pendingHostCall: { key: "k", name: "files.write", args: {}, startedAt: "t" },
        }),
      ),
    ).toBe("Waiting on files.write");
    expect(describeRunStatus(run({ status: "interrupted", resumable: true }))).toBe(
      "Interrupted · can resume",
    );
    expect(
      describeRunStatus(run({ status: "failed", error: { kind: "Declined", message: "no" } })),
    ).toBe("Failed · Declined");
  });

  it("offers resume and cancel only where they apply", () => {
    expect(canResume(run({ status: "interrupted", resumable: true }))).toBe(true);
    expect(canResume(run({ status: "interrupted", resumable: false }))).toBe(false);
    expect(canResume(run({ status: "completed" }))).toBe(false);
    expect(canCancel(run({ status: "waiting" }))).toBe(true);
    expect(canCancel(run({ status: "completed" }))).toBe(false);
  });

  it("finds the one pending approval", () => {
    const request = {
      requestId: "codemode:run_1:k",
      runId: "run_1",
      key: "k",
      name: "files.write" as const,
      args: { path: "a" },
      summary: "Write a",
      status: "pending" as const,
      requestedAt: "t",
    };
    expect(pendingApproval(run({ approvals: [request] }))).toBe(request);
    expect(pendingApproval(run({ approvals: [] }))).toBeNull();
  });

  it("formats log lines and values", () => {
    expect(formatLogLine({ seq: 1, level: "warn", text: "careful", at: "at-00" })).toBe(
      "! careful",
    );
    expect(formatValue({ kind: "string", json: "a", preview: "a" })).toBe('"a"');
    expect(formatValue({ kind: "array", json: [1, 2], preview: "" })).toBe("Array(2)");
    expect(formatValue({ kind: "object", json: { a: 1 }, preview: "" })).toBe("{1 keys}");
    expect(formatValue(null)).toBe("");
  });

  it("summarises a program by its first statement", () => {
    expect(summarizeCode("\n\n  const a = 1\nreturn a")).toBe("const a = 1");
    expect(summarizeCode("x".repeat(80), 10)).toBe("xxxxxxxxx…");
  });
});
