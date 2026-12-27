import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

export function cancellableClaudeMessageStream(
  queryRuntime: AsyncIterable<SDKMessage>,
  options: { readonly prestart: boolean },
): AsyncIterable<SDKMessage> {
  // An SDK query's return() queues behind the pending next(), which never settles while Claude is idle, so cancellation must win that race.
  // SDK discovery waits for a handshake that starts on the first iterator read, so prestart issues it now.
  const iterator = queryRuntime[Symbol.asyncIterator]();
  let firstResult = options.prestart ? iterator.next() : undefined;
  void firstResult?.catch(() => undefined);
  const doneResult: IteratorResult<SDKMessage> = { done: true, value: undefined };
  // Racing each read against one session-long promise keeps every message alive until that promise settles.
  const pendingReads = new Set<(result: IteratorResult<SDKMessage>) => void>();
  let closed = false;

  const messageIterator: AsyncIterableIterator<SDKMessage> = {
    next: () => {
      if (closed) {
        return Promise.resolve(doneResult);
      }
      const result = firstResult ?? iterator.next();
      firstResult = undefined;
      return new Promise((resolve, reject) => {
        pendingReads.add(resolve);
        result.then(
          (value) => {
            pendingReads.delete(resolve);
            resolve(value);
          },
          (error: unknown) => {
            pendingReads.delete(resolve);
            reject(error);
          },
        );
      });
    },
    return: async () => {
      if (!closed) {
        closed = true;
        for (const resolve of pendingReads) resolve(doneResult);
        pendingReads.clear();
        const returnResult = iterator.return?.();
        if (returnResult) {
          void returnResult.catch(() => undefined);
        }
      }
      return doneResult;
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
  return messageIterator;
}
