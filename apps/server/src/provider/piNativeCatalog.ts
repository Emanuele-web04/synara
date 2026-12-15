import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

/** Pi starts a refresh inside registerNativeProvider but returns void, and refreshes can supersede each other; await this one. */
export async function registerPiNativeCatalog(
  runtime: ModelRuntime,
  provider: Parameters<ModelRuntime["registerNativeProvider"]>[0],
): Promise<void> {
  const refresh = runtime.refresh;
  const ownRefresh = Object.hasOwn(runtime, "refresh");
  let registration: ReturnType<ModelRuntime["refresh"]> | undefined;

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
  await (registration ?? runtime.refresh({ allowNetwork: false }));
}
