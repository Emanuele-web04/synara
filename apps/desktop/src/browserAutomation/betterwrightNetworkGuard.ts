import { NetworkPolicy } from "betterwright/policy";
import type { createGuardProxy } from "betterwright/guard-proxy";
import type { Session } from "electron";

export interface BetterwrightNetworkGuardLease {
  readonly closed: boolean;
  release(): Promise<void>;
}

// Chromium restarts its network service after a ~15 s startup block, dropping in-flight session calls; retry them.
export const NETWORK_GUARD_CALL_TIMEOUT_MS = 3_000;
export const NETWORK_GUARD_CALL_ATTEMPTS = 5;

export class BetterwrightNetworkGuard {
  readonly policy = new NetworkPolicy({ allowLoopback: true });
  private proxy: ReturnType<typeof createGuardProxy> | undefined;
  private initializing: Promise<void> | undefined;
  private nextTurn = Promise.resolve();
  private disposed = false;

  constructor(private readonly browserSession: Session) {}

  initialize(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error("Browser network guard is closed."));
    this.initializing ??= (async () => {
      if (!this.proxy) {
        const { createGuardProxy } = await import("betterwright/guard-proxy");
        this.proxy = createGuardProxy({
          guardUrl: async (url, details) => this.policy.check(url, details),
          executeId: () => "browser-session",
        });
      }
      const port = await this.proxy.ensure();
      await this.answered("install the session proxy", () =>
        this.browserSession.setProxy({
          mode: "fixed_servers",
          proxyRules: `socks5://127.0.0.1:${port}`,
          proxyBypassRules: "<-loopback>",
        }),
      );
      await this.answered("close existing connections", () =>
        this.browserSession.closeAllConnections(),
      );
    })();
    return this.initializing;
  }

  private async answered(action: string, call: () => Promise<void>): Promise<void> {
    for (let attempt = 1; attempt <= NETWORK_GUARD_CALL_ATTEMPTS; attempt += 1) {
      let timer: NodeJS.Timeout | undefined;
      try {
        const wasAnswered = await Promise.race([
          call().then(() => true),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), NETWORK_GUARD_CALL_TIMEOUT_MS);
          }),
        ]);
        if (wasAnswered) return;
      } finally {
        clearTimeout(timer);
      }
      console.warn(
        `[Synara browser] The browser session did not ${action} within ${NETWORK_GUARD_CALL_TIMEOUT_MS} ms (attempt ${attempt} of ${NETWORK_GUARD_CALL_ATTEMPTS}).`,
      );
    }
    throw new Error(
      `Browser network guard could not ${action}: the browser session never answered.`,
    );
  }

  async attach(signal?: AbortSignal): Promise<BetterwrightNetworkGuardLease> {
    signal?.throwIfAborted();
    if (this.disposed) throw new Error("Browser network guard is closed.");
    const previous = this.nextTurn;
    let finishTurn!: () => void;
    const turn = new Promise<void>((resolve) => {
      finishTurn = resolve;
    });
    this.nextTurn = previous.then(() => turn);
    try {
      await waitForTurn(previous, signal);
      signal?.throwIfAborted();
      await this.initialize();
      signal?.throwIfAborted();
      if (this.disposed) throw new Error("Browser network guard is closed.");
      let closed = false;
      const guard = this;
      return {
        get closed() {
          return closed || guard.disposed;
        },
        release: async () => {
          closed = true;
          finishTurn();
        },
      };
    } catch (error) {
      finishTurn();
      throw error;
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.initializing?.catch(() => {});
    await this.proxy?.close();
  }
}

async function waitForTurn(turn: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return turn;
  let onAbort!: () => void;
  try {
    await new Promise<void>((resolve, reject) => {
      onAbort = () => reject(signal.reason ?? new Error("Browser control was interrupted."));
      signal.addEventListener("abort", onAbort, { once: true });
      turn.then(resolve, reject);
      if (signal.aborted) onAbort();
    });
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

const guardsBySession = new WeakMap<Session, BetterwrightNetworkGuard>();

export function getBetterwrightNetworkGuard(browserSession: Session): BetterwrightNetworkGuard {
  let guard = guardsBySession.get(browserSession);
  if (!guard) {
    guard = new BetterwrightNetworkGuard(browserSession);
    guardsBySession.set(browserSession, guard);
  }
  return guard;
}
