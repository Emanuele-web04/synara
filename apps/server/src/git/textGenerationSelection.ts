import {
  GIT_TEXT_GENERATION_PROVIDERS,
  type GitTextGenerationProvider,
  type ModelSelection,
  type ProviderKind,
  type ProviderStartOptions,
  type ServerSettings,
} from "@synara/contracts";
import {
  mergeProviderStartOptions,
  providerStartOptionsFromInstance,
  resolveModelSelectionInstanceId,
  resolveProviderInstance,
} from "@synara/shared/providerInstances";
import { providerStartOptionsFromServerSettings } from "@synara/shared/serverSettings";

export const GIT_TEXT_GENERATION_PROVIDER_ORDER = GIT_TEXT_GENERATION_PROVIDERS;
export type { GitTextGenerationProvider };

const GIT_TEXT_GENERATION_PROVIDER_SET = new Set<ProviderKind>(GIT_TEXT_GENERATION_PROVIDERS);

export interface TextGenerationProviderInput {
  readonly modelSelection: ModelSelection;
  readonly providerOptions?: ProviderStartOptions;
  readonly codexHomePath?: string;
}

export function hasDedicatedTextGenerationProvider(
  provider: ProviderKind | undefined,
): provider is GitTextGenerationProvider {
  return provider !== undefined && GIT_TEXT_GENERATION_PROVIDER_SET.has(provider);
}

export function resolveTextGenerationInputForSelection(
  modelSelection: ModelSelection | undefined,
  providerOptions: ProviderStartOptions | undefined,
  resolvedProvider?: ProviderKind,
): TextGenerationProviderInput | null {
  if (!modelSelection) {
    return null;
  }
  const routedModelSelection =
    resolvedProvider !== undefined && resolvedProvider !== modelSelection.provider
      ? ({
          provider: resolvedProvider,
          instanceId: modelSelection.instanceId,
          model: modelSelection.model,
        } as ModelSelection)
      : modelSelection;
  if (!hasDedicatedTextGenerationProvider(routedModelSelection.provider)) {
    return null;
  }

  if (routedModelSelection.provider === "codex") {
    return {
      modelSelection: routedModelSelection,
      ...(providerOptions ? { providerOptions } : {}),
      ...(providerOptions?.codex?.homePath
        ? { codexHomePath: providerOptions.codex.homePath }
        : {}),
    };
  }

  return {
    modelSelection: routedModelSelection,
    ...(providerOptions ? { providerOptions } : {}),
  };
}

export function buildGitTextGenerationCallInput(input: {
  readonly textGenerationModel?: string | undefined;
  readonly textGenerationModelSelection?: ModelSelection | undefined;
  readonly codexHomePath?: string | undefined;
  readonly providerOptions?: ProviderStartOptions | undefined;
}): {
  readonly model?: string;
  readonly modelSelection?: ModelSelection;
  readonly codexHomePath?: string;
  readonly providerOptions?: ProviderStartOptions;
} {
  const modelSelection = input.textGenerationModelSelection;
  const model = input.textGenerationModel?.trim() || modelSelection?.model;

  return {
    ...(model ? { model } : {}),
    ...(modelSelection ? { modelSelection } : {}),
    ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
    ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
  };
}

/**
 * The text model the user picked in Settings (`textGenerationModelSelection`) with its launch
 * options, or null when its provider is turned off or cannot generate text.
 */
export function resolveSettingsTextGenerationInput(
  settings: ServerSettings,
): TextGenerationProviderInput | null {
  const selection = settings.textGenerationModelSelection;
  const instance = resolveProviderInstance(settings, {
    provider: selection.provider,
    instanceId: resolveModelSelectionInstanceId(selection),
  });
  if (!instance?.enabled) return null;
  return resolveTextGenerationInputForSelection(
    selection,
    mergeProviderStartOptions(
      providerStartOptionsFromServerSettings(settings),
      providerStartOptionsFromInstance(instance),
    ),
    instance.driver,
  );
}
