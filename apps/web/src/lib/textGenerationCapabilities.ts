import {
  GIT_TEXT_GENERATION_PROVIDERS,
  type ModelSelection,
  type ProviderKind,
} from "@synara/contracts";

const TEXT_GENERATION_PROVIDERS = new Set<ProviderKind>(GIT_TEXT_GENERATION_PROVIDERS);

export function supportsTextGeneration(provider: ProviderKind): boolean {
  return TEXT_GENERATION_PROVIDERS.has(provider);
}

export function resolveAuxiliaryTextGenerationSelection(input: {
  readonly provider: ProviderKind;
  readonly modelSelection: ModelSelection;
}): ModelSelection | null {
  return supportsTextGeneration(input.provider) ? input.modelSelection : null;
}
