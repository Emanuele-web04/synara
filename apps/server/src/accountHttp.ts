import {
  accountTransportUrl,
  createAccountClient,
  type AccountClient,
} from "@synara/shared/account";
import { lazyModule } from "./lazyModule.ts";

/** Node's fetch keeps idle sockets 4 s but polls are 10-60 s apart, so each poll paid a new TCP and TLS handshake. */
export const ACCOUNT_KEEP_ALIVE_MS = 65_000;

/** Use the maintained undici: Electron's bundled 7.x calls `setTypeOfService` unguarded and can crash on a closed socket. */
const loadAccountDispatcher: () => Promise<object | undefined> = lazyModule(async () => {
  const undiciModule = await import("undici");
  const undici =
    (undiciModule as unknown as { default?: typeof undiciModule }).default ?? undiciModule;
  if (typeof undici.Dispatcher1Wrapper !== "function") return undefined;
  return new undici.Dispatcher1Wrapper(
    new undici.Agent({
      keepAliveTimeout: ACCOUNT_KEEP_ALIVE_MS,
      keepAliveMaxTimeout: ACCOUNT_KEEP_ALIVE_MS,
    }),
  );
});

export const accountFetch: typeof fetch = (async (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => {
  const dispatcher = await loadAccountDispatcher();
  return dispatcher
    ? fetch(input, { ...init, dispatcher } as unknown as RequestInit)
    : fetch(input, init);
}) as typeof fetch;

export function createServerAccountClient(accountUrl: string): AccountClient {
  return createAccountClient({ baseUrl: accountTransportUrl(accountUrl), fetch: accountFetch });
}
