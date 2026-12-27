import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { spawnParentBoundProcess } from "@synara/shared/parentBoundProcess";
import { exponentialBackoffMs, jitterMs } from "../backoff";
import { reportReliabilityIssue } from "../reliability";

const PROBE_INTERVAL_MS = 2_000;
const STABLE_PROBES = 16;

async function metricsPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

export function startCloudflareConnector(options: {
  executable: (signal: AbortSignal) => Promise<string>;
  home: string;
  configurationFile: string;
  token: (signal: AbortSignal) => Promise<string>;
  ready: (value: boolean) => void;
  active?: () => boolean;
  signal: AbortSignal;
}) {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([options.signal, lifetime.signal]);
  const wait = (ms: number) => delay(ms, undefined, { signal }).catch(() => {});
  let retryTeardown: (() => Promise<void>) | undefined;
  const done = (async () => {
    let failures = 0;
    const backoff = () =>
      wait(
        jitterMs(exponentialBackoffMs(++failures, 1_000, 60_000), {
          spread: 0.2,
          towards: "shorter",
        }),
      );
    while (!signal.aborted) {
      options.ready(false);
      let token: string;
      let executable: string;
      let port: number;
      try {
        token = await options.token(signal);
        if (signal.aborted) break;
        executable = await options.executable(signal);
        if (signal.aborted) break;
        port = await metricsPort();
      } catch {
        await backoff();
        continue;
      }
      if (signal.aborted) break;
      let lastProbe = Date.now();
      let healthy = 0;
      let unready = 0;
      const owned = spawnParentBoundProcess(
        executable,
        [
          "tunnel",
          "--config",
          options.configurationFile,
          "--no-autoupdate",
          "--metrics",
          `127.0.0.1:${port}`,
          "run",
        ],
        {
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            HOME: options.home,
            USERPROFILE: options.home,
            TUNNEL_TOKEN: token,
          },
          cwd: options.home,
        },
      );
      const { child } = owned;
      let exited = false;
      child.once("error", () => {
        exited = true;
        options.ready(false);
      });
      child.once("exit", () => {
        exited = true;
        options.ready(false);
      });
      try {
        // eslint-disable-next-line no-unmodified-loop-condition
        while (!signal.aborted && !exited) {
          let ready = false;
          try {
            const response = await fetch(`http://127.0.0.1:${port}/ready`, {
              redirect: "error",
              signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
            });
            await response.body?.cancel();
            ready = response.ok;
          } catch {
            ready = false;
          }
          if (signal.aborted || exited) break;
          options.ready(ready);
          const now = Date.now();
          // Sleep and long event-loop stalls interrupt both streaks.
          if (now - lastProbe > 3 * PROBE_INTERVAL_MS || now < lastProbe) {
            healthy = 0;
            unready = 0;
          }
          lastProbe = now;
          healthy = ready ? healthy + 1 : 0;
          unready = ready || options.active?.() ? 0 : unready + 1;
          if (healthy >= STABLE_PROBES) failures = 0;
          if (unready >= STABLE_PROBES) break;
          await wait(PROBE_INTERVAL_MS);
        }
      } finally {
        options.ready(false);
        if (exited && !signal.aborted) reportReliabilityIssue("remote.connector_exited");
        await owned.stop().catch((error: unknown) => {
          retryTeardown = owned.stop;
          throw error;
        });
      }
      await backoff();
    }
  })();
  void done.catch(() => options.ready(false));
  return {
    done,
    stop: async () => {
      lifetime.abort();
      await (retryTeardown ? retryTeardown() : done);
    },
  };
}
