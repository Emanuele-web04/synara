import { DEFAULT_MODEL_BY_PROVIDER, type ModelSelection } from "@synara/contracts";
import { getDefaultModel } from "@synara/shared/model";

import { newChatDefaultInstanceIdFor, type NewChatDefault } from "../appSettings";
import { buildModelSelection } from "../providerModelOptions";

export function resolveDraftFallbackModelSelection(input: {
  projectDefault: ModelSelection | null | undefined;
  newChatDefault: NewChatDefault;
}): ModelSelection {
  const settingsProvider =
    input.newChatDefault.defaultProvider === "pi" || input.newChatDefault.defaultProvider === "omp"
      ? null
      : input.newChatDefault.defaultProvider;
  const provider = input.projectDefault?.provider ?? settingsProvider ?? "codex";
  const model =
    (provider === input.projectDefault?.provider ? input.projectDefault.model : null) ??
    getDefaultModel(provider) ??
    DEFAULT_MODEL_BY_PROVIDER.codex;
  const instanceId = newChatDefaultInstanceIdFor(
    input.newChatDefault,
    provider,
    input.projectDefault?.provider,
  );
  return instanceId
    ? buildModelSelection(provider, model, undefined, { instanceId })
    : buildModelSelection(provider, model);
}
