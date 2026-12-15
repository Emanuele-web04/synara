import type { ProviderInstanceId, ProviderKind } from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect } from "effect";

import type { ProviderAdapterError, ProviderUnsupportedError } from "../Errors.ts";
import type { ProviderAdapterShape } from "./ProviderAdapter.ts";

export interface ProviderAdapterRegistryShape {
  readonly getByInstance?: (
    instanceId: ProviderInstanceId,
    options?: { readonly allowDisabled?: boolean },
  ) => Effect.Effect<ProviderAdapterShape<ProviderAdapterError>, ProviderUnsupportedError>;

  readonly getByProvider: (
    provider: ProviderKind,
  ) => Effect.Effect<ProviderAdapterShape<ProviderAdapterError>, ProviderUnsupportedError>;

  readonly listProviders: () => Effect.Effect<ReadonlyArray<ProviderKind>>;

  readonly listInstances?: () => Effect.Effect<ReadonlyArray<ProviderInstanceId>>;
}

export class ProviderAdapterRegistry extends ServiceMap.Service<
  ProviderAdapterRegistry,
  ProviderAdapterRegistryShape
>()("synara/provider/Services/ProviderAdapterRegistry") {}
