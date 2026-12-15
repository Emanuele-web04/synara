// FILE: threadModelSummary.ts
// Purpose: Summarize a thread's model selection (provider + model name + reasoning
//          effort) for read-only surfaces such as the sidebar hover card.
// Layer: Web presentation helpers
// Exports: ThreadModelSummary, resolveThreadModelSummary
// Why: Reuses the composer's trait resolution so a thread's model reads exactly
//      the same wherever it is displayed.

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
  /** Display name of the selected model, e.g. "Sonnet 4.5". */
  modelLabel: string;
  /** Reasoning effort / thinking label, e.g. "High"; null when the model has none. */
  statusLabel: string | null;
  fastMode: boolean;
}

/**
 * The one-line label surfaces render next to the provider icon: model name plus
 * effort/status, without repeating the provider name the icon already carries
 * (e.g. "Claude Opus 5.5 · Medium", "SWE 2 · Max").
 */
export function formatThreadModelSummaryLabel(summary: ThreadModelSummary): string {
  return summary.statusLabel === null
    ? summary.modelLabel
    : `${summary.modelLabel} · ${summary.statusLabel}`;
}

/**
 * `effort` is a level chosen for one run in place of the selection's own (a
 * subagent's worker tier); a level the model does not offer is ignored.
 */
export function resolveThreadModelSummary(
  modelSelection: ModelSelection | null | undefined,
  runtimeModel?: ProviderModelDescriptor,
  translate: typeof t = t,
  effort?: string | null,
): ThreadModelSummary | null {
  if (!modelSelection) {
    return null;
  }
  // Deliberately the selection's provider, not `resolveThreadDisplayProvider`:
  // the glyph and the model name must describe the same selection, and a live
  // session can briefly report a different provider than the stored selection.
  const provider = modelSelection.provider;
  const modelLabel = formatProviderModelOptionName({
    provider,
    slug: storedModelDisplaySlug(modelSelection.model, provider),
  });
  if (modelLabel.length === 0) {
    return null;
  }
  // The prompt only matters for prompt-injected efforts (Claude's ultrathink),
  // which a stored selection never carries, so an empty draft is correct here.
  const traitsFor = (options: ProviderOptions | undefined) =>
    getComposerTraitSelection(provider, modelSelection.model, "", options, runtimeModel, translate);
  const options = modelSelection.options as ProviderOptions | undefined;
  const selected = traitsFor(options);
  // Each provider names its effort option differently; the primary select is it.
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
