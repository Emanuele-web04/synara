import {
  ProviderKind,
  type ProviderModelDescriptor,
  type ProviderOptionDescriptor,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { getModelCapabilities } from "@synara/shared/model";

import { providerModelSupportsAutoRuntimeMode } from "../../lib/runtimeMode";
import { mergeDynamicModelOptions, type ProviderOptions } from "../../providerModelOptions";
import { getComposerProviderState } from "./composerProviderRegistry";
import { getComposerTraitSelection, resolveComposerOrderedEffortLadder } from "./composerTraits";
import {
  getRuntimeAwareModelCapabilities,
  matchesPersistedClaudeModel,
  resolveOpenCodeVariantKey,
  resolveRuntimeModelDescriptor,
} from "./runtimeModelCapabilities";

it("retains saved Auto support for a floating Claude alias without live discovery", () => {
  expect(matchesPersistedClaudeModel("opus", "claude-opus-5-5", [])).toBe(true);
  expect(matchesPersistedClaudeModel("opus", "claude-sonnet-5-5", [])).toBe(false);
  expect(
    matchesPersistedClaudeModel("sonnet", "claude-sonnet-5", [
      { slug: "claude-sonnet-5", name: "Sonnet 5", aliases: ["sonnet"] },
    ]),
  ).toBe(true);
});

it.each(ProviderKind.literals)(
  "keeps one stop per advertised %s effort and uses the reported default",
  (provider) => {
    const runtimeModel = {
      slug: "fixture",
      name: "Test",
      defaultReasoningEffort: "high",
      supportedReasoningEfforts: [{ value: "low" }, { value: "high" }, { value: "high" }],
    };
    const selection = getComposerTraitSelection(
      provider,
      runtimeModel.slug,
      "",
      undefined,
      runtimeModel,
    );
    expect(selection.effortLevels.map((level) => level.value)).toEqual(["low", "high"]);
    expect(selection.defaultEffort).toBe("high");
  },
);

it("prefers an exact Cursor variant or Claude model over earlier related entries", () => {
  const cursor = [
    { slug: "sample-low", name: "Low" },
    { slug: "sample-high", name: "High" },
  ];
  expect(
    resolveRuntimeModelDescriptor({
      provider: "cursor",
      model: "sample-high",
      runtimeModels: cursor,
    }),
  ).toBe(cursor[1]);
  const claude = [
    { slug: "opus", name: "Alias", resolvedModel: "claude-opus-5" },
    { slug: "claude-opus-5", name: "Pinned" },
  ];
  expect(
    resolveRuntimeModelDescriptor({
      provider: "claudeAgent",
      model: "claude-opus-5",
      runtimeModels: claude,
    }),
  ).toBe(claude[1]);
});

describe("resolveRuntimeModelDescriptor", () => {
  it("matches a Claude model by its resolved canonical id", () => {
    const runtimeModels: ReadonlyArray<ProviderModelDescriptor> = [
      {
        slug: "sonnet",
        resolvedModel: "claude-sonnet-5",
        name: "Claude Sonnet 5",
        supportsAutoMode: false,
      },
    ];

    expect(
      resolveRuntimeModelDescriptor({
        provider: "claudeAgent",
        model: "claude-sonnet-5",
        runtimeModels,
      }),
    ).toBe(runtimeModels[0]);
  });

  it.each([
    ["opus", true],
    ["opus[1m]", true],
    ["opus[1m]", false],
  ] as const)("preserves Auto support for discovered %s (%s)", (slug, supportsAutoMode) => {
    const runtimeModels: ReadonlyArray<ProviderModelDescriptor> = [
      { slug, resolvedModel: "claude-opus-6[1m]", name: "Opus", supportsAutoMode },
    ];
    const [option] = mergeDynamicModelOptions({
      provider: "claudeAgent",
      staticOptions: [],
      dynamicModels: runtimeModels,
    });
    expect(option?.slug).toBe("claude-opus-6");
    const descriptor = resolveRuntimeModelDescriptor({
      provider: "claudeAgent",
      model: option?.slug,
      runtimeModels,
    });
    expect(descriptor).toBe(runtimeModels[0]);
    expect(
      providerModelSupportsAutoRuntimeMode("claudeAgent", descriptor, {
        provider: "claudeAgent",
        instanceId: "claudeAgent",
        driver: "claudeAgent",
        status: "ready",
        available: true,
        authStatus: "authenticated",
        supportsAutoRuntimeMode: true,
        checkedAt: new Date(0).toISOString(),
      }),
    ).toBe(supportsAutoMode);
  });

  it("prefers an exact Claude descriptor over a context-qualified fallback", () => {
    const runtimeModels: ReadonlyArray<ProviderModelDescriptor> = [
      {
        slug: "opus[1m]",
        resolvedModel: "claude-opus-6[1m]",
        name: "Opus",
        supportsAutoMode: true,
      },
      { slug: "claude-opus-6", name: "Opus", supportsAutoMode: false },
    ];
    expect(
      resolveRuntimeModelDescriptor({
        provider: "claudeAgent",
        model: "claude-opus-6",
        runtimeModels,
      }),
    ).toBe(runtimeModels[1]);
  });

  it("does not resolve an explicitly qualified selection to a bare Claude descriptor", () => {
    expect(
      resolveRuntimeModelDescriptor({
        provider: "claudeAgent",
        model: "claude-opus-6[1m]",
        runtimeModels: [{ slug: "claude-opus-6", name: "Opus", supportsAutoMode: true }],
      }),
    ).toBeUndefined();
  });
});

describe("Claude runtime effort default", () => {
  // Hosts before the adapter fix published CLI effort ladders without a default.
  const runtimeModel: ProviderModelDescriptor = {
    slug: "claude-fable-5-1",
    name: "Claude Fable 5.1",
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id, label: id })),
      },
    ],
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"].map((value) => ({
      value,
      label: value,
    })),
  };
  const selection = (options: ProviderOptions | undefined) =>
    getComposerTraitSelection("claudeAgent", "claude-fable-5-1", "", options, runtimeModel);

  it("shows an unset effort as the default instead of the first level", () => {
    expect(selection(undefined)).toMatchObject({ effort: "high", defaultEffort: "high" });
  });

  it("keeps High selected after the composer drops the default level", () => {
    const { modelOptionsForDispatch } = getComposerProviderState({
      provider: "claudeAgent",
      model: "claude-fable-5-1",
      runtimeModel,
      prompt: "",
      modelOptions: { claudeAgent: { effort: "high" } },
    });
    expect(modelOptionsForDispatch).toBeUndefined();
    expect(selection(modelOptionsForDispatch).effort).toBe("high");
    expect(selection({ effort: "medium" }).effort).toBe("medium");
  });
});

describe("runtime reasoning semantics", () => {
  const reasoningSelect: Extract<ProviderOptionDescriptor, { type: "select" }> = {
    id: "effort",
    label: "Reasoning",
    type: "select",
    role: "reasoning",
    options: [
      { id: "low", label: "Low", kind: "level", rank: 3 },
      { id: "high", label: "High", kind: "level", rank: 5 },
      { id: "xhigh", label: "Extra High", kind: "level", rank: 6 },
      {
        id: "ultracode",
        label: "Ultracode",
        kind: "mode",
        controlSource: "provider-setting",
        apiEffortValue: "xhigh",
      },
    ],
  };
  const runtimeModel: ProviderModelDescriptor = {
    slug: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    optionDescriptors: [reasoningSelect],
  };

  it("keeps a mode on its underlying effort while the mode name stays active", () => {
    const selection = getComposerTraitSelection(
      "claudeAgent",
      "claude-opus-5-5",
      "",
      {
        effort: "ultracode",
      },
      runtimeModel,
    );

    expect(selection.reasoningControl.activeKind).toBe("mode");
    expect(selection.reasoningControl.activeLevelValue).toBe("xhigh");
    expect(resolveComposerOrderedEffortLadder(selection)?.index).toBe(2);
  });

  it("does not treat a prompt-prefix mode as a level", () => {
    const selection = getComposerTraitSelection(
      "claudeAgent",
      "claude-opus-5-5",
      "Ultrathink:\nInvestigate",
      { effort: "high" },
      {
        ...runtimeModel,
        optionDescriptors: [
          {
            ...reasoningSelect,
            promptInjectedValues: ["ultrathink"],
            options: [
              ...reasoningSelect.options,
              {
                id: "ultrathink",
                label: "Ultrathink",
                kind: "mode",
                controlSource: "prompt-prefix",
              },
            ],
          },
        ],
      },
    );

    expect(selection.reasoningControl.activeKind).toBe("mode");
    expect(selection.reasoningControl.activeLevelValue).toBeNull();
    expect(resolveComposerOrderedEffortLadder(selection)).toBeNull();
  });
});

describe("resolveOpenCodeVariantKey", () => {
  const runtimeModel: ProviderModelDescriptor = {
    slug: "openai/gpt-5.6",
    name: "GPT-5.6",
    supportedReasoningEfforts: [
      { value: "fast", label: "Fast", kind: "level", rank: 5, apiEffortValue: "high" },
      { value: "deep", label: "Deep", kind: "level", rank: 6, apiEffortValue: "xhigh" },
    ],
    defaultReasoningEffort: "deep",
  };

  it("maps a saved inner effort to its variant key", () => {
    expect(resolveOpenCodeVariantKey("high", runtimeModel)).toBe("fast");
  });

  it("keeps a saved variant key unchanged", () => {
    expect(resolveOpenCodeVariantKey("deep", runtimeModel)).toBe("deep");
  });

  it("prefers an exact variant key over another variant's effort", () => {
    const collision: ProviderModelDescriptor = {
      ...runtimeModel,
      supportedReasoningEfforts: [
        { value: "fast", kind: "level", rank: 5, apiEffortValue: "high" },
        { value: "high", kind: "level", rank: 4, apiEffortValue: "medium" },
      ],
    };

    expect(resolveOpenCodeVariantKey("high", collision)).toBe("high");
  });

  it("keeps an unknown value unchanged", () => {
    expect(resolveOpenCodeVariantKey("turbo", runtimeModel)).toBe("turbo");
  });

  it("keeps a value when the catalog is unavailable", () => {
    expect(resolveOpenCodeVariantKey("high", undefined)).toBe("high");
  });
});

describe("fast-mode ownership", () => {
  const discovered = (slug: string): ProviderModelDescriptor => ({
    slug,
    name: slug,
    supportedReasoningEfforts: [{ value: "low" }, { value: "high" }],
  });

  it("defers to the static table for Claude when discovery omits the flag", () => {
    expect(getModelCapabilities("claudeAgent", "claude-opus-5").supportsFastMode).toBe(true);
    expect(
      getRuntimeAwareModelCapabilities({
        provider: "claudeAgent",
        model: "claude-opus-5",
        runtimeModel: discovered("claude-opus-5"),
      }).supportsFastMode,
    ).toBe(true);
  });

  it("keeps an explicit Claude fast-mode denial", () => {
    expect(
      getRuntimeAwareModelCapabilities({
        provider: "claudeAgent",
        model: "claude-opus-5",
        runtimeModel: { ...discovered("claude-opus-5"), supportsFastMode: false },
      }).supportsFastMode,
    ).toBe(false);
  });

  it("does not resurrect static fast mode for a discovered codex, cursor or devin model", () => {
    const cases = [
      ["codex", "gpt-6-astra"],
      ["cursor", "composer-2.5"],
      ["devin", "swe-1-6"],
    ] as const;
    for (const [provider, model] of cases) {
      expect(getModelCapabilities(provider, model).supportsFastMode).toBe(true);
      expect(
        getRuntimeAwareModelCapabilities({ provider, model, runtimeModel: discovered(model) })
          .supportsFastMode,
      ).toBe(false);
    }
  });
});
