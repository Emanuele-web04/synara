import type {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionRuntimeStatus,
  RuntimeMode,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { Option, ServiceMap } from "effect";
import type { Effect } from "effect";

import type {
  ProviderSessionDirectoryPersistenceError,
  ProviderValidationError,
} from "../Errors.ts";

export interface ProviderRuntimeBinding {
  readonly threadId: ThreadId;
  readonly provider: ProviderDriverKind;
  readonly providerInstanceId: ProviderInstanceId;
  readonly adapterKey?: string;
  readonly status?: ProviderSessionRuntimeStatus;
  readonly lifecycleGeneration?: string;
  readonly lastSeenAt?: string;
  readonly resumeCursor?: unknown | null;
  readonly runtimePayload?: unknown | null;
  readonly runtimeMode?: RuntimeMode;
}

export type ProviderRuntimeBindingUpsert = Omit<ProviderRuntimeBinding, "providerInstanceId"> & {
  readonly providerInstanceId?: ProviderInstanceId;
};

export type ProviderSessionDirectoryReadError = ProviderSessionDirectoryPersistenceError;

export type ProviderSessionDirectoryWriteError =
  | ProviderValidationError
  | ProviderSessionDirectoryPersistenceError;

export const PROVIDER_RESTORE_PROFILE_FINGERPRINT = "providerRestoreProfileFingerprint";
export const PROVIDER_BINDING_RESTORED_WHILE_ACTIVE = "providerBindingRestoredWhileActive";

export interface ProviderSessionDirectoryShape {
  readonly upsert: (
    binding: ProviderRuntimeBindingUpsert,
  ) => Effect.Effect<void, ProviderSessionDirectoryWriteError>;

  readonly getProvider: (
    threadId: ThreadId,
  ) => Effect.Effect<ProviderDriverKind, ProviderSessionDirectoryReadError>;

  readonly getBinding: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<ProviderRuntimeBinding>, ProviderSessionDirectoryReadError>;

  /** Reinsert a previously committed binding for this verified live owner. */
  readonly restoreMissingActiveBinding?: (owner: {
    readonly threadId: ThreadId;
    readonly provider: ProviderDriverKind;
    readonly providerInstanceId: ProviderInstanceId;
    readonly runtimeMode: RuntimeMode;
    readonly lifecycleGeneration: string;
    readonly profileFingerprint: string;
    readonly turnId: TurnId;
  }) => Effect.Effect<boolean, ProviderSessionDirectoryWriteError>;

  readonly remove: (
    threadId: ThreadId,
  ) => Effect.Effect<void, ProviderSessionDirectoryPersistenceError>;

  readonly listThreadIds: () => Effect.Effect<
    ReadonlyArray<ThreadId>,
    ProviderSessionDirectoryPersistenceError
  >;

  readonly listBindings: () => Effect.Effect<
    ReadonlyArray<ProviderRuntimeBinding>,
    ProviderSessionDirectoryPersistenceError
  >;
}

export class ProviderSessionDirectory extends ServiceMap.Service<
  ProviderSessionDirectory,
  ProviderSessionDirectoryShape
>()("synara/provider/Services/ProviderSessionDirectory") {}
