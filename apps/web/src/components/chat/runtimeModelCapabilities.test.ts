import {
  ProviderKind,
  ProviderModelOptions,
  type ProviderModelDescriptor,
  type ProviderOptionDescriptor,
} from "@synara/contracts";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { getModelCapabilities, reasoningDescriptorId } from "@synara/shared/model";

import { collapseCursorModelVariants } from "../../cursorModelVariants";
import { providerModelSupportsAutoRuntimeMode } from "../../lib/runtimeMode";
import { mergeDynamicModelOptions, type ProviderOptions } from "../../providerModelOptions";
import { getComposerProviderState } from "./composerProviderRegistry";
import { getComposerTraitSelection, planComposerEffortSetIndex } from "./composerTraits";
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

it.each(
  ProviderKind.literals.flatMap((provider) =>
    ["catalog", "descriptor"].map((source) => ({ provider, source })),
  ),
)("uses the $provider $source for bars, the saved key and dispatch", ({ provider, source }) => {
  const key = reasoningDescriptorId(provider);
  const values = ["low", "high", "high"];
  const runtimeModel: ProviderModelDescriptor = {
    slug: "fixture",
    name: "Test",
    defaultReasoningEffort: "high",
    ...(source === "catalog"
      ? { supportedReasoningEfforts: values.map((value) => ({ value })) }
      : {
          optionDescriptors: [
            {
              id: key,
              type: "select" as const,
              label: "Reasoning",
              options: values.map((id) => ({ id, label: id })),
            },
          ],
        }),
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
  expect(selection.reasoningControl.ladder?.index).toBe(1);
  const plan = planComposerEffortSetIndex({ provider, selection, prompt: "", index: 0 });
  expect(plan).toEqual({ kind: "options", patch: { [key]: "low" } });
  const modelOptions = Schema.decodeUnknownSync(ProviderModelOptions)({
    [provider]: plan?.kind === "options" ? plan.patch : {},
  });
  const state = getComposerProviderState({
    provider,
    model: runtimeModel.slug,
    runtimeModel,
    prompt: "",
    modelOptions,
  });
  expect(state.modelOptionsForDispatch).toMatchObject({ [key]: "low" });
  expect(state.promptEffort).toBe("low");
});

it.each(["pi", "omp"] as const)(
  "preserves %s while loading, then rejects an unavailable saved level",
  (provider) => {
    const input = {
      provider,
      model: "acme/model",
      prompt: "",
      modelOptions: { [provider]: { thinkingLevel: "max" } },
    };
    expect(getComposerProviderState(input).modelOptionsForDispatch).toEqual({
      thinkingLevel: "max",
    });
    const runtimeModel = { slug: input.model, name: "Model" };
    expect(
      getComposerProviderState({ ...input, runtimeModel }).modelOptionsForDispatch,
    ).toBeUndefined();
    expect(
      getComposerProviderState({
        ...input,
        runtimeModel: { ...runtimeModel, supportedReasoningEfforts: [{ value: "max" }] },
      }).modelOptionsForDispatch,
    ).toEqual({ thinkingLevel: "max" });
  },
);

it("recognizes legacy Claude modes on a model absent from the static catalog", () => {
  const runtimeModel = {
    slug: "claude-new",
    name: "Claude",
    supportedReasoningEfforts: ["low", "xhigh", "ultracode", "ultrathink"].map((value) => ({
      value,
    })),
  };
  const selection = getComposerTraitSelection(
    "claudeAgent",
    runtimeModel.slug,
    "",
    { effort: "ultracode" },
    runtimeModel,
  );
  expect(selection.reasoningControl.ladder?.index).toBe(1);
  expect(selection.reasoningControl.modes.map((mode) => mode.value)).toEqual([
    "ultracode",
    "ultrathink",
  ]);
  expect(selection.promptInjectedValues).toEqual(["ultrathink"]);
  expect(
    getComposerProviderState({
      provider: "claudeAgent",
      model: runtimeModel.slug,
      runtimeModel,
      prompt: "",
      modelOptions: { claudeAgent: { effort: "ultrathink" } },
    }).modelOptionsForDispatch,
  ).toBeUndefined();
});

it.each(["constructor", "__proto__"])(
  "treats a model or effort named %s as provider data",
  (slug) => {
    const selection = getComposerTraitSelection(
      "opencode",
      slug,
      "",
      { variant: slug },
      {
        slug,
        name: "Custom",
        supportedReasoningEfforts: [{ value: "low" }, { value: slug, rank: 7 }],
      },
    );
    expect(selection.reasoningControl.ladder?.index).toBe(1);
    expect(selection.effort).toBe(slug);
  },
);

it("keeps the current and default OpenCode aliases distinct across selection and dispatch", () => {
  const runtimeModel: ProviderModelDescriptor = {
    slug: "acme/model",
    name: "Custom",
    defaultReasoningEffort: "low",
    optionDescriptors: [
      {
        type: "select",
        id: "variant",
        label: "Variant",
        currentValue: "high",
        options: [
          { id: "fast", label: "Fast", rank: 3, apiEffortValue: "low" },
          { id: "deep", label: "Deep", rank: 5, apiEffortValue: "high" },
        ],
      },
    ],
  };
  const selection = getComposerTraitSelection(
    "opencode",
    runtimeModel.slug,
    "",
    undefined,
    runtimeModel,
  );
  expect(selection).toMatchObject({ effort: "deep", defaultEffort: "fast" });
  expect(
    getComposerProviderState({
      provider: "opencode",
      model: runtimeModel.slug,
      runtimeModel,
      prompt: "",
      modelOptions: undefined,
    }),
  ).toMatchObject({ promptEffort: "deep", modelOptionsForDispatch: undefined });
});

it("keeps static reasoning when runtime descriptors only concern speed", () => {
  const runtimeModel: ProviderModelDescriptor = {
    slug: "gpt-5.5",
    name: "GPT",
    supportsFastMode: true,
    optionDescriptors: [{ id: "fastMode", type: "boolean", label: "Fast mode" }],
  };
  const selection = getComposerTraitSelection(
    "codex",
    runtimeModel.slug,
    "",
    { reasoningEffort: "low" },
    runtimeModel,
  );
  expect(selection.reasoningControl.ladder?.levels.map((l) => l.value)).toEqual([
    "low",
    "medium",
    "high",
    "xhigh",
  ]);
  expect(selection.effort).toBe("low");
});

it.each([undefined, false])("respects Cursor boolean descriptors when flags are %s", (flag) => {
  const [runtimeModel] = collapseCursorModelVariants([
    {
      slug: "custom",
      name: "Custom",
      supportsFastMode: flag,
      supportsThinkingToggle: flag,
      optionDescriptors: [
        { id: "fastMode", label: "Speed", type: "boolean" },
        { id: "thinking", label: "Thinking", type: "boolean" },
      ],
    },
  ]);
  const cursor = { fastMode: true, thinking: false };
  const selection = getComposerTraitSelection("cursor", "custom", "", cursor, runtimeModel);
  const state = getComposerProviderState({
    provider: "cursor",
    model: "custom",
    prompt: "",
    runtimeModel,
    modelOptions: { cursor },
  });
  if (flag === false) {
    expect(selection.fastModeDescriptor).toBeNull();
    expect(selection.thinkingDescriptor).toBeNull();
    expect(state.modelOptionsForDispatch).toBeUndefined();
  } else {
    expect(selection.fastModeEnabled).toBe(true);
    expect(selection.thinkingEnabled).toBe(false);
    expect(state.modelOptionsForDispatch).toMatchObject(cursor);
  }
});

it("dispatches the selected Cursor descriptor value when the current level differs from the default", () => {
  const [runtimeModel] = collapseCursorModelVariants([
    {
      slug: "custom",
      name: "Custom",
      supportsThinkingToggle: true,
      contextWindowOptions: [
        { value: "200k", label: "200K" },
        { value: "1m", label: "1M" },
      ],
      defaultReasoningEffort: "low",
      optionDescriptors: [
        {
          id: "reasoningEffort",
          type: "select",
          label: "Effort",
          currentValue: "high",
          options: [
            { id: "high", label: "High" },
            { id: "low", label: "Low" },
          ],
        },
      ],
    },
  ]);
  const cursor = { thinking: false, contextWindow: "1m" };
  const selection = getComposerTraitSelection("cursor", "custom", "", cursor, runtimeModel);
  const state = getComposerProviderState({
    provider: "cursor",
    model: "custom",
    runtimeModel,
    prompt: "",
    modelOptions: { cursor },
  });
  expect(selection).toMatchObject({ effort: "high", thinkingEnabled: false, contextWindow: "1m" });
  expect(state.modelOptionsForDispatch).toMatchObject({
    ...cursor,
    reasoningEffort: selection.effort,
  });
});

it("keeps a partial descriptor list separate from model-specific reasoning", () => {
  const selection = getComposerTraitSelection(
    "pi",
    "test",
    "",
    { thinkingLevel: "high" },
    {
      slug: "test",
      name: "Test",
      supportedReasoningEfforts: [{ value: "auto" }, { value: "high" }, { value: "off" }],
      optionDescriptors: [
        {
          id: "contextWindow",
          type: "select",
          label: "Context",
          options: [
            { id: "1m", label: "1M" },
            { id: "200k", label: "200K" },
          ],
        },
      ],
    },
  );
  expect(selection.contextWindowOptions).toHaveLength(2);
  expect(selection.reasoningControl.ladder?.levels.map((level) => level.value)).toEqual([
    "off",
    "high",
  ]);
  expect(selection.effortLevels.map((level) => level.value)).toEqual(["high", "off"]);
});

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
    expect(selection.reasoningControl.ladder?.index).toBe(2);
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
    expect(selection.reasoningControl.ladder).toBeNull();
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

  const variants = (runtimeModel: ProviderModelDescriptor) =>
    getRuntimeAwareModelCapabilities({
      provider: "opencode",
      model: runtimeModel.slug,
      runtimeModel,
    }).variantOptions;

  it("maps a saved inner effort to its variant key", () => {
    expect(resolveOpenCodeVariantKey("high", variants(runtimeModel))).toBe("fast");
  });

  it("keeps a saved variant key unchanged", () => {
    expect(resolveOpenCodeVariantKey("deep", variants(runtimeModel))).toBe("deep");
  });

  it("prefers an exact variant key over another variant's effort", () => {
    const collision: ProviderModelDescriptor = {
      ...runtimeModel,
      supportedReasoningEfforts: [
        { value: "fast", kind: "level", rank: 5, apiEffortValue: "high" },
        { value: "high", kind: "level", rank: 4, apiEffortValue: "medium" },
      ],
    };

    expect(resolveOpenCodeVariantKey("high", variants(collision))).toBe("high");
  });

  it("keeps an unknown value unchanged", () => {
    expect(resolveOpenCodeVariantKey("turbo", variants(runtimeModel))).toBe("turbo");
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
