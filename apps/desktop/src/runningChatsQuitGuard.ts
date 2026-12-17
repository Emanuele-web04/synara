import type {
  DesktopQuitConfirmationReference,
  DesktopQuitConfirmationResponse,
} from "@synara/contracts";

const DEFAULT_TIMEOUT_MS = 3000;

export function shouldPromptForRunningChatsBeforeQuit(reason: string): boolean {
  return reason === "window-close" || reason === "before-quit";
}

export function parseQuitConfirmationReference(
  payload: unknown,
): DesktopQuitConfirmationReference | null {
  if (payload == null || typeof payload !== "object") {
    return null;
  }
  const requestId = (payload as { readonly requestId?: unknown }).requestId;
  if (typeof requestId !== "string" || requestId.trim().length === 0) {
    return null;
  }
  return { requestId };
}

export function parseQuitConfirmationResponse(
  payload: unknown,
): DesktopQuitConfirmationResponse | null {
  if (payload == null || typeof payload !== "object") {
    return null;
  }
  const record = payload as {
    readonly requestId?: unknown;
    readonly phase?: unknown;
    readonly allow?: unknown;
  };
  if (typeof record.requestId !== "string" || record.requestId.trim().length === 0) {
    return null;
  }
  if (record.phase === "ready") {
    return { requestId: record.requestId, phase: "ready" };
  }
  if (record.phase === "decision" && typeof record.allow === "boolean") {
    return {
      requestId: record.requestId,
      phase: "decision",
      allow: record.allow,
    };
  }
  return null;
}

export interface RunningChatsQuitGuard {
  readonly hasAllowedQuit: () => boolean;
  readonly hasPendingAsk: () => boolean;
  readonly cancelPending: () => void;
  readonly allowPending: () => void;
  readonly repeatQuit: (notify: (requestId: string) => void) => void;
  readonly receiveResponse: (payload: unknown) => void;
  readonly beginCommit: (requestId: string) => boolean;
  readonly askRenderer: (input: {
    readonly send: (request: DesktopQuitConfirmationReference) => void;
    readonly isRendererAvailable: () => boolean;
    readonly onReady?: () => void;
    readonly timeoutMs?: number;
    readonly withdraw?: (requestId: string) => void;
  }) => Promise<boolean>;
}

interface PendingQuitConfirmation {
  readonly requestId: string;
  readonly withdraw: ((requestId: string) => void) | undefined;
  readonly onReady: (() => void) | undefined;
  readonly timeoutMs: number;
  waitingForDecision: boolean;
  notifyRepeat: ((requestId: string) => void) | null;
  deadline: ReturnType<typeof setTimeout> | null;
  committed: boolean;
  readonly resolve: (allow: boolean) => void;
}

const clearDeadline = (current: PendingQuitConfirmation | null): void => {
  if (current?.deadline) {
    clearTimeout(current.deadline);
    current.deadline = null;
  }
};

export function makeRunningChatsQuitGuard(
  createRequestId: () => string = () => crypto.randomUUID(),
): RunningChatsQuitGuard {
  let allowed = false;
  let inFlight: Promise<boolean> | null = null;
  let pending: PendingQuitConfirmation | null = null;

  const notifyOrQuit = (
    current: PendingQuitConfirmation,
    notify: (requestId: string) => void,
  ): void => {
    try {
      notify(current.requestId);
    } catch {
      finish(true);
    }
  };

  const finish = (allow: boolean, options?: { readonly withdraw?: boolean }): void => {
    const current = pending;
    pending = null;
    clearDeadline(current);
    if (allow) {
      allowed = true;
    }
    if (options?.withdraw && current) {
      try {
        current.withdraw?.(current.requestId);
      } catch {}
    }
    current?.resolve(allow);
  };

  const armDeadline = (current: PendingQuitConfirmation): void => {
    clearDeadline(current);
    current.deadline = setTimeout(() => {
      if (pending?.requestId === current.requestId) {
        finish(true);
      }
    }, current.timeoutMs);
  };

  return {
    hasAllowedQuit: () => allowed,
    hasPendingAsk: () => pending !== null,
    cancelPending(): void {
      if (pending?.committed) {
        return;
      }
      finish(false, { withdraw: true });
    },
    allowPending(): void {
      const current = pending;
      pending = null;
      clearDeadline(current);
      current?.resolve(true);
    },
    repeatQuit(notify): void {
      const current = pending;
      if (!current) {
        return;
      }
      if (!current.waitingForDecision) {
        current.notifyRepeat = notify;
        return;
      }
      armDeadline(current);
      notifyOrQuit(current, notify);
    },
    beginCommit(requestId: string): boolean {
      if (pending?.requestId !== requestId) {
        return false;
      }
      pending.committed = true;
      armDeadline(pending);
      return true;
    },
    receiveResponse(payload: unknown): void {
      const response = parseQuitConfirmationResponse(payload);
      if (!response || pending == null || response.requestId !== pending.requestId) {
        return;
      }
      if (response.phase === "decision") {
        if (pending.committed && !response.allow) {
          return;
        }
        finish(response.allow);
        return;
      }
      clearDeadline(pending);
      pending.waitingForDecision = true;
      pending.onReady?.();
      const notifyRepeat = pending.notifyRepeat;
      if (notifyRepeat) {
        pending.notifyRepeat = null;
        armDeadline(pending);
        notifyOrQuit(pending, notifyRepeat);
      }
    },
    askRenderer(input): Promise<boolean> {
      if (allowed) {
        return Promise.resolve(true);
      }
      if (inFlight) {
        return inFlight;
      }
      if (!input.isRendererAvailable()) {
        return Promise.resolve(true);
      }

      inFlight = new Promise<boolean>((resolve) => {
        const requestId = createRequestId();
        pending = {
          requestId,
          withdraw: input.withdraw,
          onReady: input.onReady,
          timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          waitingForDecision: false,
          notifyRepeat: null,
          deadline: null,
          committed: false,
          resolve: (allow) => {
            inFlight = null;
            resolve(allow);
          },
        };
        armDeadline(pending);
        try {
          input.send({ requestId });
        } catch {
          finish(true);
        }
      });
      return inFlight;
    },
  };
}
