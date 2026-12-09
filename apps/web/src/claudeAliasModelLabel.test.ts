// FILE: claudeAliasModelLabel.test.ts
// Purpose: A thread or draft that stored a bare Claude alias (`fable`) shows and
// keeps the model Claude Code resolves that alias to, not the static alias table's.
// Layer: Web unit tests
// Depends on: providerModelOptions merge, composer model state, model picker label.

import { PROVIDER_DISPLAY_NAMES, type ProviderKind } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { getAppModelOptions } from "./appSettings";
import { resolveProviderModelLabel } from "./components/chat/ProviderModelPicker";
import { normalizeModelSelection as normalizeDraftModelSelection } from "./composerDraftModels";
import { deriveEffectiveComposerModelState } from "./composerDraftStore";
import { mergeDynamicModelOptions, type ProviderModelOption } from "./providerModelOptions";
import { normalizeModelSelection as normalizeStoredThreadModelSelection } from "./storeNormalization";

// Claude Code 2.1.335's supportedModels() payload (alias rows), captured from the live CLI.
const CLAUDE_CODE_2_1_335_DISCOVERY = [
  { slug: "default", resolvedModel: "claude-opus-5-5", name: "Default (recommended)" },
  { slug: "opus", resolvedModel: "claude-opus-5-5", name: "Opus 5.5" },
  { slug: "fable", resolvedModel: "claude-fable-5-2", name: "Fable 5.2" },
  { slug: "sonnet", resolvedModel: "claude-sonnet-5-5", name: "Sonnet 5.5" },
  { slug: "haiku", resolvedModel: "claude-haiku-5-5", name: "Haiku 5.5" },
  { slug: "claude-fable-5-1", resolvedModel: "claude-fable-5-1", name: "Fable 5.1" },
  { slug: "claude-sonnet-5", resolvedModel: "claude-sonnet-5", name: "Sonnet 5" },
];

const PROVIDER_KINDS = Object.keys(PROVIDER_DISPLAY_NAMES) as ProviderKind[];

const EMPTY_CUSTOM_MODELS = Object.fromEntries(
  PROVIDER_KINDS.map((provider) => [provider, []]),
) as unknown as Record<ProviderKind, readonly string[]>;

function claudeOptions(
  dynamicModels: ReadonlyArray<{ slug: string; resolvedModel?: string; name?: string }>,
): ReadonlyArray<ProviderModelOption> {
  return mergeDynamicModelOptions({
    provider: "claudeAgent",
    staticOptions: getAppModelOptions("claudeAgent", []),
    dynamicModels,
  });
}

function composerModel(
  stored: { thread?: string; draft?: string },
  options: ReadonlyArray<ProviderModelOption>,
) {
  // Both go through the same normalization the app applies when it loads them.
  const threadModelSelection = stored.thread
    ? normalizeStoredThreadModelSelection(
        { provider: "claudeAgent" as const, model: stored.thread },
        null,
      )
    : null;
  const draftModelSelection = stored.draft
    ? normalizeDraftModelSelection({ provider: "claudeAgent", model: stored.draft })
    : null;
  const selectedModel = deriveEffectiveComposerModelState({
    draft: draftModelSelection
      ? {
          modelSelectionByProvider: { claudeAgent: draftModelSelection },
          activeProvider: "claudeAgent",
        }
      : null,
    selectedProvider: "claudeAgent",
    threadModelSelection,
    projectModelSelection: null,
    customModelsByProvider: EMPTY_CUSTOM_MODELS,
    availableModelOptionsByProvider: { claudeAgent: options },
  }).selectedModel;
  const modelOptionsByProvider = Object.fromEntries(
    PROVIDER_KINDS.map((provider) => [provider, provider === "claudeAgent" ? options : []]),
  ) as unknown as Record<ProviderKind, ReadonlyArray<ProviderModelOption>>;
  return {
    selectedModel,
    label: resolveProviderModelLabel({
      provider: "claudeAgent",
      lockedProvider: "claudeAgent",
      model: selectedModel,
      modelOptionsByProvider,
    }),
  };
}

describe("a thread stored with a bare Claude alias", () => {
  it("labels and keeps the model Claude Code runs for `fable`", () => {
    expect(
      composerModel({ thread: "fable" }, claudeOptions(CLAUDE_CODE_2_1_335_DISCOVERY)),
    ).toEqual({
      selectedModel: "claude-fable-5-2",
      label: "Claude Fable 5.2",
    });
  });

  it("follows discovery for every bare alias Claude Code reports", () => {
    const options = claudeOptions(CLAUDE_CODE_2_1_335_DISCOVERY);
    expect(composerModel({ thread: "opus" }, options).label).toBe("Claude Opus 5.5");
    expect(composerModel({ thread: "sonnet" }, options).label).toBe("Claude Sonnet 5.5");
    expect(composerModel({ thread: "haiku" }, options).label).toBe("Claude Haiku 5.5");
    // Exact ids keep their own model.
    expect(composerModel({ thread: "claude-fable-5-1" }, options).label).toBe("Claude Fable 5.1");
  });

  it("follows a Claude release newer than the static catalog and alias table", () => {
    const options = claudeOptions(
      CLAUDE_CODE_2_1_335_DISCOVERY.map((model) =>
        model.slug === "fable" ? { ...model, resolvedModel: "claude-fable-5-3" } : model,
      ),
    );
    expect(composerModel({ thread: "fable" }, options)).toEqual({
      selectedModel: "claude-fable-5-3",
      label: "Claude Fable 5.3",
    });
  });

  it("follows an older CLI that still resolves an alias to a previous release", () => {
    const options = claudeOptions(
      CLAUDE_CODE_2_1_335_DISCOVERY.map((model) =>
        model.slug === "sonnet" ? { ...model, resolvedModel: "claude-sonnet-5" } : model,
      ),
    );
    expect(composerModel({ thread: "sonnet" }, options).label).toBe("Claude Sonnet 5");
  });

  it("labels a draft stored with `fable` the same way", () => {
    expect(composerModel({ draft: "fable" }, claudeOptions(CLAUDE_CODE_2_1_335_DISCOVERY))).toEqual(
      { selectedModel: "claude-fable-5-2", label: "Claude Fable 5.2" },
    );
  });

  it("falls back to the updated alias table before discovery answers", () => {
    expect(composerModel({ thread: "fable" }, getAppModelOptions("claudeAgent", [])).label).toBe(
      "Claude Fable 5.2",
    );
  });
});
