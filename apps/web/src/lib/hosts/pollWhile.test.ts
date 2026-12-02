import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pollWhile } from "./pollWhile";

describe("pollWhile", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("never starts a poll while the previous one is still running", async () => {
    let finishTask!: (value: string) => void;
    const task = new Promise<string>((resolve) => {
      finishTask = resolve;
    });
    const pending: Array<() => void> = [];
    const poll = vi.fn(() => new Promise<void>((resolve) => pending.push(resolve)));
    const result = pollWhile(task, poll, 1_000);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(poll).toHaveBeenCalledTimes(1);
    pending[0]!();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(poll).toHaveBeenCalledTimes(2);

    finishTask("copied");
    await expect(result).resolves.toBe("copied");
    pending[1]!();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it("keeps polling after a failed poll and stops when aborted", async () => {
    const controller = new AbortController();
    const poll = vi.fn(async () => {
      throw new Error("progress unavailable");
    });
    void pollWhile(new Promise(() => {}), poll, 1_000, controller.signal);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(poll).toHaveBeenCalledTimes(2);
    controller.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(poll).toHaveBeenCalledTimes(2);
  });
});
