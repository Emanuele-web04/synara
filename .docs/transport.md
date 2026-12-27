# Transport

How the browser and server talk: connect negotiation, WebSocket compression, and static asset delivery.

Synara's transport was originally built for localhost, where bandwidth is free and latency is negligible. The mechanisms below exist because neither holds over a real network — they are also what makes running a session against a remote host practical.

## Connect negotiation

Connecting is a **single handshake**. The browser first asks `/ws/negotiate` (HTTP) what the server speaks, then opens the feature socket at `/ws` carrying the negotiated answer as query parameters.

```mermaid
sequenceDiagram
    participant Browser
    participant Transport as WsTransport
    participant Server as wsRpc

    Browser->>Transport: Load app
    Transport->>Server: GET /ws/negotiate?epoch&min/maxRevision&clientBuild
    Server-->>Transport: epoch, negotiatedRevision, serverInstanceId, capabilities
    Transport->>Server: Upgrade /ws?epoch&revision&clientBuild&serverInstance
    Server-->>Transport: 101 + permessage-deflate
```

`/ws/negotiate` returns the protocol epoch, the negotiated revision, the server's **instance id**, and the capability list. The socket request includes the client build, protocol epoch, negotiated revision, and server instance ID.

`validateWsFeatureCompatibility` ([`wsCompatibility.ts`][2]) rejects a mismatch with **HTTP 426** and a typed reason. The first matching row applies. A missing or blank revision is read as zero.

| Condition                                            | Reason                         | Client action   |
| ---------------------------------------------------- | ------------------------------ | --------------- |
| Epoch missing or mismatched                          | `WS_NEGOTIATION_REQUIRED`      | `reload`        |
| Revision below the server's minimum                  | `WS_PROTOCOL_INCOMPATIBLE`     | `update-client` |
| Other invalid revision or revision above the maximum | `WS_PROTOCOL_INCOMPATIBLE`     | `update-server` |
| Client build missing or blank                        | `WS_NEGOTIATION_REQUIRED`      | `reload`        |
| `serverInstanceId` missing or mismatched             | `WS_SERVER_GENERATION_CHANGED` | `reload`        |

The instance id is a fresh UUID per server boot. That is what makes a restart mid-negotiation detectable: a client holding credentials from a previous server generation is told to reload rather than silently talking a stale protocol against a new process. A 426 on `/ws` is therefore **expected behaviour** for any client that has not negotiated — not a fault.

## WebSocket compression

`permessage-deflate` is negotiated on the feature socket with **context takeover**, so each frame is compressed against the window left by previous frames. Orchestration traffic is highly repetitive JSON — the same envelope keys with a few fields changed — so the repeated structure costs almost nothing after the first message. Measured against representative orchestration frames, this is roughly a 79% reduction.

Two safety properties matter more than the ratio:

- **`maxPayload` is enforced on the decompressed size.** Compression cannot be used to smuggle an oversized frame past the limit.
- **Compression is negotiated only on the feature socket path.** The dispatch in [`nodeHttpServer.ts`][1] fails closed: a socket on any other path gets no compression rather than silently inheriting it. `upgradePathAllowsCompression` is the single point that decides this.

## Stream window

Each stream chunk normally waits for the client's Ack before the next one is sent, which costs a round trip per chunk. A client that handles frames strictly in order can send `x-synara-stream-window: <n>` as a header of a stream request, and the server then keeps up to `n` chunks (at most 8) in flight for that stream ([`wsStreamWindow.ts`][5]). A socket stops running ahead at 32 unacknowledged chunks or 1 MiB. Without the header a stream keeps one chunk in flight, as before. The iPhone app sends it; the web app does not.

## Remote sessions

A remote phone reaches the server through an outer WebSocket (`/ws/host/v2`) that carries an inner TLS 1.3 connection pinned to this host, then authorizes on an inner WebSocket (`/v2/rpc`). Three optional steps save round trips and one saves bytes. Each one is ignored by a peer that does not know it.

| Step                                                                                 | How it is negotiated                                                                                                                                                                                  | What the host guarantees                                                                                                                                                |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The TLS ClientHello travels in the outer upgrade request                             | `X-Synara-Client-Hello` (base64url, at most 4,096 characters). The host confirms with `X-Synara-Client-Hello: accepted` in its `101`; without that, the phone sends the same bytes as the first frame | A first frame that is a TLS handshake record must repeat the header, or the connection ends. An invalid value is ignored and not confirmed                              |
| Authorization leaves right behind the inner upgrade request                          | None needed: the phone sends it only after TLS has verified the pinned host                                                                                                                           | The same checks as before                                                                                                                                               |
| Shell and chat subscriptions follow the authorization without waiting for its answer | The host lists `early-rpc` in `X-Synara-Remote-Auth`; the phone adds `earlyRpc: true` to its authorization                                                                                            | They are held within the existing pre-authorization limits and forwarded only after authorization, revocation and compatibility checks pass. Otherwise they are dropped |
| `session_ready` leaves out the compatibility answer the phone already has            | The phone sends the server instance it knows as `knownServerInstanceId`, only to a host that listed `early-rpc`                                                                                       | It is left out only when that is the running instance. The negotiation itself still runs                                                                                |

The phone uses an early subscription only if the server instance and capabilities are the ones it was written for and its cursor is still current. If not, it cancels that subscription and subscribes again.

Every connection does a full TLS handshake: no peer resumes a session, so the host asks OpenSSL for its small stateful tickets.

## Static assets

The build emits `.br` and `.gz` sidecars next to each asset. [`staticAssets.ts`][3] serves the best encoding the client actually accepts, falling back to identity.

| Encoding | Full bundle | Reduction |
| -------- | ----------- | --------- |
| identity | 18.09 MB    | —         |
| gzip     | 4.44 MB     | 75.4%     |
| brotli   | 3.63 MB     | 79.9%     |

Details that are easy to get wrong and are therefore tested:

- **`Accept-Encoding` parsing ranks `identity` among the codings** rather than special-casing it, so `identity;q=0` and `br;q=0` both behave per RFC 9110. An encoding explicitly refused with `q=0` is never served.
- **Conditional requests** use weak comparison for `If-None-Match`, and the ETag varies by encoding — a brotli response and an identity response of the same file are different entities.
- **Cache lifetime follows content addressing.** Hashed assets are `public, max-age=31536000, immutable`; `index.html` is `no-cache`. Caching the entry document would pin a browser to a stale bundle, so it is deliberately excluded.

## Thread subscription and cursor resume

Subscribing to a thread can **resume from a cursor** instead of refetching full history ([`threadDetailResumeCursors.ts`][4]).

Resume is fenced by a high-water mark. The server trusts a cursor only when the subject thread still exists, the gap to the journal head is non-negative (hard purges can lower the head below a cursor a client legitimately held), and the gap fits the replay limit. Any other cursor falls back to the full-snapshot path **inside the same stream** — the client is served a snapshot as if it had never sent a cursor, with no extra round trip. (`ORCHESTRATION_RESNAPSHOT_REQUIRED` is the snapshot path's own fence for a replay that can no longer cover its gap; the resume shortcut never emits it.) The fence is deliberately conservative: a redundant snapshot is wasteful, a stale delta is wrong, so any doubt resolves toward the snapshot.

A batched shell resume (`batchReplay`) reads up to 4,096 journal rows but sends only the latest event of each thread, so a busy chat does not force a full snapshot of the list. Chat replays are never merged: a client may retry with an older cursor, and only the original sequences let it drop what it already has.

The `afterSequence` field is optional on the subscribe input, so an older client simply never sends it and receives full snapshots exactly as before.

Cursor state also gates sidebar prewarming: a speculative prewarm subscription is only cheap when it can resume from a cursor, so threads without cached detail are not prewarmed from scroll position and pay their first full snapshot when actually opened. That trades a slightly colder first open of a never-viewed thread for not spending the per-client thread-stream budget on full-history streams the user may never look at.

[1]: ../apps/server/src/nodeHttpServer.ts
[2]: ../apps/server/src/wsCompatibility.ts
[3]: ../apps/server/src/staticAssets.ts
[4]: ../apps/web/src/threadDetailResumeCursors.ts
[5]: ../apps/server/src/wsStreamWindow.ts
