# Remote latency benchmark

Measures what a paired iPhone feels: connecting, coming back, sending and streaming. The real built
server runs on an isolated home with synthetic data, and the real `SynaraCore` connection, sync and
outbox layers of Synara iOS run against it through a network shaper. No hosted service, provider account or personal data is involved.

## Run

```bash
bun run build --filter=@synara/cli
```

```bash
cd <SynaraIOS>/Synara/SynaraCore && swift build --build-tests -c release -Xswiftc -enable-testing -Xswiftc -DDEBUG
```

```bash
bun benchmarks/remote-latency/run.ts --ios=<SynaraIOS> --tag=after --compare=before
```

Record `--tag=before` first with `--dist=<server build of the old commit>`. The phone side always comes
from this SynaraIOS build, so such a comparison covers the server only.
`--network` and `--scenarios` narrow a run. Needs macOS with Xcode and Node 24
(`SYNARA_BENCH_NODE`).

## Metrics

| Metric                                  | Meaning                                                                                                                                        |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `cold`                                  | Empty cache, no session credential or remembered host, until the open chat and the chat list are live                                          |
| `resume`, `resumeAfter25s`              | Foreground after a suspend until both are live on a new socket                                                                                 |
| `resumeMissedTurn`, `resumeMissedShell` | The same after missing a 300-delta reply, or 150 renames of the open chat                                                                      |
| `drop`                                  | Offline, then online again                                                                                                                     |
| `reset`                                 | The network answers with a reset                                                                                                               |
| `quickReturn`                           | Foreground with the socket still kept, until a title the host sets after the return shows in the chat and the list. `dials` are spares         |
| `deadSocketWake`                        | Foreground with a socket that died silently                                                                                                    |
| `switch`                                | Wi-Fi to cellular: the old socket goes silent while the phone stays online                                                                     |
| `sendToAck`, `sendToFirstChunk`         | Half a second after the last reply: from the durable enqueue to the host's receipt, and to the first reply text                                |
| `deltaLag`                              | From the provider writing one delta to the phone applying it                                                                                   |
| `integrity.*`                           | Lost, repeated or reordered deltas and messages while the network fails about 16 times. `lateMessages` had no finished reply within 15 seconds |

`.ms` is milliseconds; `.bytes` counts both directions on the wire, TLS included.

## Network model

| Name  | Round trip |                                           Setup |  Bandwidth |
| ----- | ---------: | ----------------------------------------------: | ---------: |
| `lan` |       4 ms |                              1 round trip (TCP) | 200 Mbit/s |
| `wan` |      40 ms | 2 round trips (TCP and the tunnel's public TLS) |  50 Mbit/s |

The account service answers the phone in 60 ms and the host in 100 ms. The shaper models neither
packet loss nor a real radio, and no Cloudflare edge is involved, so confirm on a device.
