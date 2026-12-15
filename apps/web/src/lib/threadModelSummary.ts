import type { ModelSelection, ProviderKind, ProviderModelDescriptor } from "@synara/contracts";
import { storedModelDisplaySlug } from "@synara/shared/model";
import { t } from "~/i18n";

import {
  getComposerTraitSelection,
  resolveComposerTraitStatusLabel,
  showsComposerFastModeBadge,
} from "~/components/chat/composerTraits";
import { formatProviderModelOptionName, type ProviderOptions } from "~/providerModelOptions";

export interface ThreadModelSummary {
  provider: ProviderKind;
  modelLabel: string;
  statusLabel: string | null;
  fastMode: boolean;
}

export function formatThreadModelSummaryLabel(summary: ThreadModelSummary): string {
  return summary.statusLabel === null
    ? summary.modelLabel
    : `${summary.modelLabel} · ${summary.statusLabel}`;
}

export function resolveThreadModelSummary(
  modelSelection: ModelSelection | null | undefined,
  runtimeModel?: ProviderModelDescriptor,
  translate: typeof t = t,
  effort?: string | null,
): ThreadModelSummary | null {
  if (!modelSelection) {
    return null;
  }
  // Use the selection's provider, not resolveThreadDisplayProvider: a live session can briefly report a different provider.
  const provider = modelSelection.provider;
  const modelLabel = formatProviderModelOptionName({
    provider,
    slug: storedModelDisplaySlug(modelSelection.model, provider),
  });
  if (modelLabel.length === 0) {
    return null;
  }
  // The prompt matters only for prompt-injected efforts (Claude's ultrathink), which a stored selection never carries.
  const traitsFor = (options: ProviderOptions | undefined) =>
    getComposerTraitSelection(provider, modelSelection.model, "", options, runtimeModel, translate);
  const options = modelSelection.options as ProviderOptions | undefined;
  const selected = traitsFor(options);
  const effortDescriptor = selected.primarySelectDescriptor;
  const traits =
    effort && effortDescriptor?.options.some((option) => option.id === effort)
      ? traitsFor({ ...options, [effortDescriptor.id]: effort } as ProviderOptions)
      : selected;
  return {
    provider,
    modelLabel,
    statusLabel: resolveComposerTraitStatusLabel(traits, translate),
    fastMode: showsComposerFastModeBadge(traits),
  };
}
