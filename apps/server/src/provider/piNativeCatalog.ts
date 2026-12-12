import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

/**
 * Pi starts a refresh synchronously inside registerNativeProvider but returns
 * void. A second refresh can supersede the first in either order because both
 * read models.json before claiming their generation. Await the registration's
 * own refresh so the next runtime can read the published catalog immediately.
 */
export async function registerPiNativeCatalog(
  runtime: ModelRuntime,
  provider: Parameters<ModelRuntime["registerNativeProvider"]>[0],
): Promise<void> {
  const refresh = runtime.refresh;
  const ownRefresh = Object.hasOwn(runtime, "refresh");
  let registration: ReturnType<ModelRuntime["refresh"]> | undefined;

  // Capture only the synchronous call. Restore the instance's account-specific
  // refresh (or its prototype method) before yielding to any other work.
  runtime.refresh = (options) => {
    registration = refresh.call(runtime, options);
    return registration;
  };
  try {
    runtime.registerNativeProvider(provider);
  } finally {
    if (ownRefresh) runtime.refresh = refresh;
    else Reflect.deleteProperty(runtime, "refresh");
  }
  // A selected CLI may use an SDK that leaves refresh to the caller.
  await (registration ?? runtime.refresh({ allowNetwork: false }));
}
