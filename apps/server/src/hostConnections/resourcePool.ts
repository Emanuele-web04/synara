import http from "node:http";
import type { Duplex } from "node:stream";
import { signDpopProof } from "@synara/shared/deviceKey";
import {
  remoteResourcePresentationUrl,
  remoteResourceRoute,
  REMOTE_RESOURCE_PATH,
} from "@synara/shared/remoteResources";
import type { RemoteResourceReference } from "@synara/contracts";
import { openRemoteTlsChannel, type DialIdentity, type RemoteChannelInput } from "./dialer";
import { proxyResourceRequest, resourceRequestHeaders } from "../remoteTransport/resourceProxy";

/**
 * How a pool reaches one host and authorizes a request on it. Remote v2 uses a pinned TLS
 * channel and DPoP; a desktop-managed SSH host uses `ssh -W` and its SSH capability (ADR 0017).
 */
export interface ResourceChannel {
  readonly environmentId: string;
  readonly expiresAtSeconds: number;
  readonly open: (signal: AbortSignal) => Promise<Duplex>;
  readonly authorize: (method: string, encodedReference: string) => Promise<Record<string, string>>;
}

type RemoteV2PoolInput = RemoteChannelInput & {
  readonly identity: DialIdentity;
  readonly credential: string;
  readonly credentialExpiresAtSeconds: number;
};

function remoteV2ResourceChannel(input: RemoteV2PoolInput): ResourceChannel {
  return {
    environmentId: input.anchor.environmentId,
    expiresAtSeconds: input.credentialExpiresAtSeconds,
    open: async (signal) =>
      (
        await openRemoteTlsChannel({
          ...input,
          signal: input.signal ? AbortSignal.any([input.signal, signal]) : signal,
        })
      ).socket,
    authorize: async (method, encoded) => ({
      authorization: `DPoP ${input.credential}`,
      dpop: await signDpopProof({
        key: input.identity.key,
        publicJwk: input.identity.publicJwk,
        method,
        url: remoteResourcePresentationUrl(input.anchor.environmentId, encoded),
        accessToken: input.credential,
      }),
    }),
  };
}

/** One small keepalive pool per authorized host credential, never per renderer. */
export class RemoteResourcePool {
  readonly #channel: ResourceChannel;
  readonly #agent = new http.Agent({
    keepAlive: true,
    maxSockets: 2,
    maxTotalSockets: 2,
    maxFreeSockets: 2,
    scheduling: "fifo",
    timeout: 30_000,
  });
  readonly #lifetime = new AbortController();
  readonly #active = new Set<http.ServerResponse>();
  readonly #expiry: NodeJS.Timeout;
  #pending = 0;
  #transfers = 0;
  readonly #waiting: Array<() => void> = [];
  constructor(input: RemoteV2PoolInput | { readonly channel: ResourceChannel }) {
    const channel = "channel" in input ? input.channel : remoteV2ResourceChannel(input);
    this.#channel = channel;
    this.#agent.createConnection = (_options, callback) => {
      void channel.open(this.#lifetime.signal).then(
        (socket) => {
          if (this.#lifetime.signal.aborted) {
            socket.destroy();
            callback?.(new Error("Remote resource pool closed"), undefined as unknown as Duplex);
          } else callback?.(null, socket);
        },
        (error: Error) => callback?.(error, undefined as unknown as Duplex),
      );
      return undefined as unknown as Duplex;
    };
    this.#expiry = setTimeout(
      () => this.close(),
      Math.max(1, channel.expiresAtSeconds * 1000 - Date.now()),
    );
    this.#expiry.unref();
  }
  get closed(): boolean {
    return this.#lifetime.signal.aborted;
  }
  close(): void {
    if (this.closed) return;
    this.#lifetime.abort();
    clearTimeout(this.#expiry);
    for (const response of this.#active) response.destroy();
    this.#active.clear();
    this.#agent.destroy();
  }
  private acquire(response: http.ServerResponse): Promise<() => void> {
    if (this.closed || response.destroyed)
      return Promise.reject(new Error("Remote transfer cancelled"));
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        response.off("close", cancel);
      };
      const cancel = () => {
        const index = this.#waiting.indexOf(start);
        if (index >= 0) this.#waiting.splice(index, 1);
        cleanup();
        reject(new Error("Remote resource queue cancelled"));
      };
      const start = () => {
        cleanup();
        this.#transfers++;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.#transfers--;
          this.#waiting.shift()?.();
        });
      };
      if (this.#transfers < 2) start();
      else {
        this.#waiting.push(start);
        response.once("close", cancel);
        timer = setTimeout(cancel, 30_000);
        timer.unref();
      }
    });
  }
  async forward(
    request: http.IncomingMessage,
    response: http.ServerResponse,
    reference: RemoteResourceReference,
  ): Promise<void> {
    if (this.closed || reference.environmentId !== this.#channel.environmentId)
      throw new Error("Remote resource authorization expired");
    if (this.#pending >= 32) throw new Error("Remote resource request limit exceeded");
    const route = remoteResourceRoute(reference.resource);
    if (request.method !== route.method) throw new Error("Wrong resource method");
    const headers = resourceRequestHeaders(request.headers, route.maxBodyBytes);
    this.#pending++;
    this.#active.add(response);
    let released = false;
    let permit: (() => void) | undefined;
    const release = () => {
      if (!released) {
        released = true;
        this.#pending--;
        this.#active.delete(response);
        permit?.();
      }
    };
    response.once("close", release);
    try {
      // Node Agent does not count asynchronous createConnection attempts until
      // their callbacks return. Bound admission before dialing as well as sockets.
      permit = await this.acquire(response);
      if (released) {
        permit();
        throw new Error("Remote resource cancelled");
      }
      const encoded = JSON.stringify(reference);
      const authorization = await this.#channel.authorize(route.method, encoded);
      if (this.closed || response.destroyed) throw new Error("Remote resource cancelled");
      proxyResourceRequest({
        request,
        response,
        maxBodyBytes: route.maxBodyBytes,
        target: {
          hostname: "remote.invalid",
          port: 80,
          agent: this.#agent,
          method: route.method,
          path: `${REMOTE_RESOURCE_PATH}?${new URLSearchParams({ reference: encoded })}`,
          headers: { ...headers, ...authorization },
        },
        onDone: release,
      });
    } catch (error) {
      release();
      throw error;
    }
  }
}
