import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface PkcePair {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
}

export function createPkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function createSsoState(): string {
  return randomBytes(16).toString("base64url");
}

const CALLBACK_PATH = "/callback";

/** Static page: nothing from the request may be echoed, since anyone guessing the port can render it. */
const SUCCESS_PAGE = `<!doctype html><meta charset="utf-8"><title>Synara</title>
<body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h1 style="font-size:1.2rem">Signed in</h1>
<p>You can close this window and return to Synara.</p></div></body>`;

const FAILURE_PAGE = `<!doctype html><meta charset="utf-8"><title>Synara</title>
<body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h1 style="font-size:1.2rem">Sign-in not completed</h1>
<p>You can close this window and try again from Synara.</p></div></body>`;

export interface SsoCallbackListener {
  readonly redirectUri: string;
  waitForCode(): Promise<string>;
  close(): void;
}

export interface StartSsoCallbackListenerOptions {
  readonly state: string;
  readonly timeoutMs: number;
}

export function startSsoCallbackListener(
  options: StartSsoCallbackListenerOptions,
): Promise<SsoCallbackListener> {
  let settle: { resolve: (code: string) => void; reject: (error: Error) => void } | undefined;
  const outcome = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // Latched promise: a rejection before anyone calls `waitForCode` must not become unhandled.
  outcome.catch(() => {});
  let settled = false;

  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (settled || url.pathname !== CALLBACK_PATH) {
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }

    const fail = (status: number, reason: string) => {
      settled = true;
      response.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(FAILURE_PAGE);
      settle?.reject(new Error(reason));
      finish();
    };

    // The provider's `error` value is untrusted and not read.
    if (url.searchParams.has("error")) {
      fail(200, "The sign-in was cancelled or denied in the browser.");
      return;
    }
    if (url.searchParams.get("state") !== options.state) {
      fail(400, "The sign-in callback did not match this attempt. Start a new sign-in.");
      return;
    }
    const code = url.searchParams.get("code");
    if (!code) {
      fail(400, "The sign-in callback carried no authorization code. Start a new sign-in.");
      return;
    }

    settled = true;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(SUCCESS_PAGE);
    settle?.resolve(code);
    finish();
  });

  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      settle?.reject(new Error("The sign-in attempt timed out. Start a new one."));
    }
    finish();
  }, options.timeoutMs);
  // The timer must never keep the server process alive on its own.
  timer.unref();

  function finish(): void {
    clearTimeout(timer);
    server.close();
    // Idle keep-alive connections (the browser's) would otherwise hold the
    // listener open past close().
    server.closeAllConnections?.();
  }

  return new Promise<SsoCallbackListener>((resolveStart, rejectStart) => {
    server.once("error", rejectStart);
    // Loopback only: this listener must never be reachable from another host.
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolveStart({
        redirectUri: `http://127.0.0.1:${address.port}${CALLBACK_PATH}`,
        waitForCode: () => outcome,
        close: () => {
          if (!settled) {
            settled = true;
            settle?.reject(new Error("The sign-in attempt was cancelled."));
          }
          finish();
        },
      });
    });
  });
}
