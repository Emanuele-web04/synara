import { expect, it, vi } from "vitest";

import { makeRetryableTeardown } from "./retryableTeardown";

it("retries only the cleanups that failed, then stays done", async () => {
  const closed = vi.fn();
  const connector = vi
    .fn(async (): Promise<void> => {})
    .mockRejectedValueOnce(new Error("child exit not confirmed"));
  const teardown = makeRetryableTeardown([closed, connector], Promise.resolve());

  const first = teardown();
  expect(teardown()).toBe(first);
  await expect(first).rejects.toThrow("child exit not confirmed");
  await teardown();
  await teardown();
  expect(closed).toHaveBeenCalledTimes(1);
  expect(connector).toHaveBeenCalledTimes(2);
});

it("waits for setup and owns cleanups registered before it finished", async () => {
  const setup = Promise.withResolvers<void>();
  const cleanups: Array<() => void> = [];
  const teardown = makeRetryableTeardown(cleanups, setup.promise);
  const late = vi.fn();
  const stopping = teardown();
  cleanups.push(late);
  setup.resolve();
  await stopping;
  expect(late).toHaveBeenCalledOnce();
});
