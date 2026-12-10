/**
 * DevinAdapter - Devin CLI ACP implementation of the generic provider contract.
 *
 * @module DevinAdapter
 */
import type {
  DevinExecutionTarget,
  ProviderListCommandsInput,
  ProviderListCommandsResult,
} from "@synara/contracts";
import { type Effect, ServiceMap } from "effect";

import type { ProviderAdapterError } from "../Errors.ts";
import type { ProviderAdapterShape } from "./ProviderAdapter.ts";

export interface DevinAdapterShape extends ProviderAdapterShape<ProviderAdapterError> {
  readonly provider: "devin";
  readonly stopTask: NonNullable<ProviderAdapterShape<ProviderAdapterError>["stopTask"]>;
  readonly backgroundTask: NonNullable<
    ProviderAdapterShape<ProviderAdapterError>["backgroundTask"]
  >;
  // Discovery resolves the execution target from the server's provider profile.
  readonly listCommands?: (
    input: ProviderListCommandsInput & { readonly execution?: DevinExecutionTarget },
  ) => Effect.Effect<ProviderListCommandsResult, ProviderAdapterError>;
}

export class DevinAdapter extends ServiceMap.Service<DevinAdapter, DevinAdapterShape>()(
  "synara/provider/Services/DevinAdapter",
) {}
