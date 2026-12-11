import { setTimeout as delay } from "node:timers/promises";
import type { ComputerLaunchAppResult, ComputerWindow } from "@synara/contracts";
import { withDesktopOperationSignal } from "./DesktopOperationQueue.ts";

const unavailable = (windowReason: NonNullable<ComputerLaunchAppResult["windowReason"]>) => ({
  window: null,
  windowStatus: "no_usable_window" as const,
  windowReason,
});

/** Match an app name/path conservatively; ambiguity never picks a window. */
export async function waitForWindow(
  read: () => Promise<readonly ComputerWindow[]>,
  app: string,
  timeoutMs: number,
  signal?: AbortSignal,
  target?: {
    readonly pid?: number;
    readonly checkInputReady?: (windowId: string) => Promise<void>;
  },
): Promise<Pick<ComputerLaunchAppResult, "window" | "windowStatus" | "windowReason">> {
  return boundedLaunchRead(
    (probeSignal) => probeWindow(read, app, timeoutMs, probeSignal, target),
    timeoutMs,
    signal,
    unavailable("input_unavailable"),
  );
}

/** Bound only post-launch observation; the launch itself has already been sent. */
export async function boundedLaunchRead<T>(
  read: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  unavailable: T,
): Promise<T> {
  const controller = new AbortController();
  const probeSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => {
        controller.abort(new Error("Launch window observation timed out."));
        reject(controller.signal.reason);
      },
      Math.min(2_000, Math.max(1, timeoutMs || 2_000)),
    );
    timer.unref?.();
  });
  try {
    probeSignal.throwIfAborted();
    const result = await Promise.race([
      withDesktopOperationSignal(probeSignal, () => read(probeSignal)),
      timeout,
    ]);
    probeSignal.throwIfAborted();
    return result;
  } catch {
    signal?.throwIfAborted();
    return unavailable;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}

async function probeWindow(
  read: () => Promise<readonly ComputerWindow[]>,
  app: string,
  timeoutMs: number,
  signal: AbortSignal,
  target:
    | { readonly pid?: number; readonly checkInputReady?: (windowId: string) => Promise<void> }
    | undefined,
): Promise<Pick<ComputerLaunchAppResult, "window" | "windowStatus" | "windowReason">> {
  const name = app
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/\.app$/i, "")
    .toLocaleLowerCase();
  const deadline = performance.now() + Math.min(2_000, Math.max(0, timeoutMs));
  while (true) {
    signal?.throwIfAborted();
    const matches = (await read()).filter((window) =>
      target?.pid !== undefined
        ? window.pid === target.pid
        : window.appName?.toLocaleLowerCase() === name,
    );
    signal?.throwIfAborted();
    // Titles, visibility and size do not prove which same-app window is the
    // requested document. Keep the choice explicit when siblings exist.
    if (matches.length > 1) return unavailable("ambiguous");
    const candidate = matches[0];
    const reason = !candidate
      ? "no_window"
      : candidate.onCurrentSpace === false
        ? "off_space"
        : !candidate.visible || candidate.minimized
          ? "hidden"
          : undefined;
    if (candidate && reason === undefined) {
      try {
        await target?.checkInputReady?.(candidate.id);
      } catch {
        signal?.throwIfAborted();
        return unavailable("input_unavailable");
      }
      signal?.throwIfAborted();
      return { window: candidate, windowStatus: "ready" };
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) return unavailable(reason ?? "input_unavailable");
    await delay(Math.min(150, remaining), undefined, { signal });
  }
}
