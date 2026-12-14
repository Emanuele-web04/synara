import { expensiveReadRetryDelay } from "./expensiveReadRetry";

export const errorCodeOf = (error: unknown): string | null =>
  error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : null;

/**
 * Mates and Inbox recaps both bootstrap with a list and a snapshot stream.
 * The stream wins over an older list, including its late failure. Retry only
 * these reads while the host is verifying access, never a user's action.
 */
export function startAltoLiveSync<Event, Snapshot>(options: {
  subscribe: (apply: (event: Event) => void, fail: (error: unknown) => void) => () => void;
  list: () => Promise<Snapshot>;
  applyEvent: (event: Event) => void;
  applySnapshot: (snapshot: Snapshot) => void;
  fail: (error: unknown) => void;
}) {
  let generation = 0;
  let attempts = 0;
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    const current = ++generation;
    unsubscribe?.();
    let streamAnswered = false;
    const fail = (error: unknown) => {
      if (current !== generation) return;
      const code = errorCodeOf(error);
      if (code === "BILLING_PENDING" || code === "BILLING_UNAVAILABLE") {
        clearTimeout(timer);
        timer = setTimeout(start, expensiveReadRetryDelay(attempts++, error));
      }
      options.fail(error);
    };
    unsubscribe = options.subscribe(
      (event) => {
        if (current !== generation) return;
        streamAnswered = true;
        attempts = 0;
        clearTimeout(timer);
        options.applyEvent(event);
      },
      (error) => {
        if (current !== generation) return;
        streamAnswered = true;
        clearTimeout(timer);
        fail(error);
      },
    );
    void options.list().then(
      (snapshot) => {
        if (current === generation && !streamAnswered) options.applySnapshot(snapshot);
      },
      (error: unknown) => {
        if (!streamAnswered) fail(error);
      },
    );
  };
  start();
  return () => {
    generation++;
    clearTimeout(timer);
    unsubscribe?.();
  };
}
