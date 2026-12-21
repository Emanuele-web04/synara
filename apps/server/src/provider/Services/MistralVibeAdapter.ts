import { ServiceMap } from "effect";

import type { ProviderAdapterError } from "../Errors.ts";
import type { ProviderAdapterShape } from "./ProviderAdapter.ts";

export interface MistralVibeAdapterShape extends ProviderAdapterShape<ProviderAdapterError> {
  readonly provider: "mistralVibe";
}

export class MistralVibeAdapter extends ServiceMap.Service<
  MistralVibeAdapter,
  MistralVibeAdapterShape
>()("synara/provider/Services/MistralVibeAdapter") {}
