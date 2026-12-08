import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { CodeModeRun, CodeModeStartInput, CodeModeStreamEvent } from "@synara/contracts";

import { CodeModeRepl } from "./CodeModeRepl";
import { REPL_HISTORY_STORAGE_KEY } from "./replLogic";

const nativeApi = vi.hoisted(() => ({
  codeMode: undefined as unknown,
}));

vi.mock("~/nativeApi", () => ({
  readNativeApi: () => nativeApi,
}));

afterEach(() => {
  nativeApi.codeMode = undefined;
  localStorage.removeItem(REPL_HISTORY_STORAGE_KEY);
});

const now = "2026-12-08T15:00:00.000Z";

function projection(id: string, overrides: Partial<CodeModeRun> = {}): CodeModeRun {
  return {
    id,
    threadId: null,
    title: null,
    code: "return 1",
    status: "running",
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
    value: null,
    error: null,
    logs: [],
    pendingHostCall: null,
    approvals: [],
    resumable: false,
    interruptedHostCall: null,
    ...overrides,
  };
}

it("preserves a fast completion that arrives before its start reply", async () => {
  let completeStart!: (run: CodeModeRun) => void;
  const accepted = new Promise<CodeModeRun>((resolve) => {
    completeStart = resolve;
  });
  const watch = vi.fn(async () => undefined);
  const unwatch = vi.fn(async () => undefined);
  const stream: { listener?: (event: CodeModeStreamEvent) => void } = {};
  const start = vi.fn((_input: CodeModeStartInput) => accepted);
  nativeApi.codeMode = {
    catalog: vi.fn(async () => ({ functions: [] })),
    list: vi.fn(async () => ({ runs: [] })),
    watch,
    unwatch,
    onEvent: (next: (event: CodeModeStreamEvent) => void) => {
      stream.listener = next;
      return () => {
        delete stream.listener;
      };
    },
    start,
  };
  const screen = await render(<CodeModeRepl />);

  await page.getByRole("textbox", { name: "Program" }).fill("return 42");
  await page.getByRole("button", { name: /Run/ }).click();
  const id = start.mock.calls[0]?.[0].clientRunId;
  if (!id) throw new Error("The REPL did not provide a client run ID.");
  const entry = { seq: 1, at: now, level: "log" as const, text: "calculated result" };
  stream.listener?.({
    type: "run-changed",
    run: projection("unrelated-run", { status: "failed", finishedAt: now }),
  });
  stream.listener?.({
    type: "run-changed",
    run: projection(id, {
      status: "completed",
      finishedAt: now,
      logs: [entry],
      value: { kind: "number", json: 42, preview: "42" },
    }),
  });
  stream.listener?.({ type: "log", runId: id, entry });
  completeStart(projection(id));
  await expect.element(page.getByRole("button", { name: /Run/ })).toBeEnabled();
  await expect.element(page.getByText("Finished", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/calculated result/)).toBeVisible();
  expect(page.getByText(/calculated result/).all()).toHaveLength(1);

  start.mockRejectedValueOnce(new Error("Start request rejected"));
  await page.getByRole("textbox", { name: "Program" }).fill("return 99");
  await page.getByRole("button", { name: /Run/ }).click();
  await expect.element(page.getByText("Start request rejected")).toBeVisible();
  stream.listener?.({
    type: "log",
    runId: id,
    entry: { ...entry, seq: 2, text: "last run remains selected" },
  });
  await expect.element(page.getByText(/last run remains selected/)).toBeVisible();

  await screen.unmount();
  expect(watch).toHaveBeenCalledTimes(1);
  expect(unwatch).toHaveBeenCalledTimes(1);
});
