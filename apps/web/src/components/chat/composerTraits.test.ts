import { type ProviderModelDescriptor } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  getComposerTraitSelection,
  planComposerEffortChange,
  planComposerEffortCycle,
  planComposerEffortSetIndex,
  planComposerEffortStep,
  resolveComposerEffortLadderIndex,
  resolveComposerOrderedEffortLadder,
  resolveComposerTraitStatusLabel,
} from "./composerTraits";

describe("planComposerEffortCycle", () => {
  it.each([
    ["low", "medium"],
    ["medium", "high"],
    ["high", "xhigh"],
    ["xhigh", "low"],
  ] as const)("advances Codex effort from %s to %s", (current, next) => {
    const prompt = "Fix the flaky test";
    const selection = getComposerTraitSelection("codex", "gpt-5.5", prompt, {
      reasoningEffort: current,
    });

    expect(planComposerEffortCycle({ provider: "codex", selection, prompt })).toEqual({
      kind: "options",
      patch: { reasoningEffort: next },
    });
  });

  it("advances from the model's default when no effort override exists", () => {
    const selection = getComposerTraitSelection("codex", "gpt-5.5", "", undefined);

    expect(planComposerEffortCycle({ provider: "codex", selection, prompt: "" })).toEqual({
      kind: "options",
      patch: { reasoningEffort: "high" },
    });
  });

  it("ignores models without an effort ladder or with only one effort level", () => {
    const absent = getComposerTraitSelection("codex", "custom-model", "", undefined);
    const single = getComposerTraitSelection("codex", "custom-model", "", undefined, {
      slug: "custom-model",
      name: "Custom model",
      supportedReasoningEfforts: [{ value: "high", label: "High" }],
      defaultReasoningEffort: "high",
    });

    expect(
      planComposerEffortCycle({ provider: "codex", selection: absent, prompt: "" }),
    ).toBeNull();
    expect(
      planComposerEffortCycle({ provider: "codex", selection: single, prompt: "" }),
    ).toBeNull();
  });

  it("preserves the prompt lock when Ultrathink controls effort", () => {
    const prompt = "Ultrathink:\nFix the flaky test";
    const selection = getComposerTraitSelection("claudeAgent", "claude-opus-4-8", prompt, {
      effort: "low",
    });

    expect(planComposerEffortCycle({ provider: "claudeAgent", selection, prompt })).toBeNull();
  });

  it.each([
    ["max", "low"],
    ["ultracode", "max"],
  ] as const)(
    "skips prompt-injected Ultrathink from %s without rewriting the draft",
    (current, next) => {
      const prompt = "Fix the flaky test";
      const selection = getComposerTraitSelection("claudeAgent", "claude-opus-4-8", prompt, {
        effort: current,
      });

      expect(planComposerEffortCycle({ provider: "claudeAgent", selection, prompt })).toEqual({
        kind: "options",
        patch: { effort: next },
      });
    },
  );

  it("ignores a ladder with only one persisted level after excluding prompt injection", () => {
    const selection = getComposerTraitSelection("claudeAgent", "custom-model", "", undefined, {
      slug: "custom-model",
      name: "Custom model",
      optionDescriptors: [
        {
          id: "effort",
          label: "Effort",
          type: "select",
          options: [
            { id: "low", label: "Low", isDefault: true },
            { id: "ultrathink", label: "Ultrathink" },
          ],
          promptInjectedValues: ["ultrathink"],
        },
      ],
    });

    expect(planComposerEffortCycle({ provider: "claudeAgent", selection, prompt: "" })).toBeNull();
  });

  it("uses the OpenCode runtime variant descriptor without cycling context options", () => {
    const selection = getComposerTraitSelection(
      "opencode",
      "acme/custom-model",
      "",
      {
        variant: "low",
      },
      {
        slug: "acme/custom-model",
        name: "Custom model",
        optionDescriptors: [
          {
            id: "contextWindow",
            label: "Context window",
            type: "select",
            options: [
              { id: "200k", label: "200K", isDefault: true },
              { id: "1m", label: "1M" },
            ],
          },
          {
            id: "variant",
            label: "Variant",
            type: "select",
            options: [
              { id: "low", label: "Low", isDefault: true },
              { id: "high", label: "High" },
            ],
          },
        ],
      },
    );

    expect(planComposerEffortCycle({ provider: "opencode", selection, prompt: "" })).toEqual({
      kind: "options",
      patch: { variant: "high" },
    });
  });

  it("persists OMP runtime effort choices under thinkingLevel", () => {
    const selection = getComposerTraitSelection(
      "omp",
      "acme/custom-model",
      "",
      {
        thinkingLevel: "off",
      },
      {
        slug: "acme/custom-model",
        name: "Custom model",
        supportedReasoningEfforts: [
          { value: "off", label: "Off" },
          { value: "high", label: "High" },
        ],
        defaultReasoningEffort: "off",
      },
    );

    expect(planComposerEffortCycle({ provider: "omp", selection, prompt: "" })).toEqual({
      kind: "options",
      patch: { thinkingLevel: "high" },
    });
  });
});

describe("planComposerEffortChange", () => {
  it("rewrites the prompt for prompt-injected levels", () => {
    const selection = getComposerTraitSelection("claudeAgent", "claude-opus-4-8", "", undefined);

    expect(
      planComposerEffortChange({
        provider: "claudeAgent",
        selection,
        prompt: "",
        value: "ultrathink",
      }),
    ).toEqual({ kind: "prompt", prompt: "Ultrathink:\n" });
    expect(
      planComposerEffortChange({
        provider: "claudeAgent",
        selection,
        prompt: "Fix the flaky test",
        value: "ultrathink",
      }),
    ).toEqual({ kind: "prompt", prompt: "Ultrathink:\nFix the flaky test" });
  });

  it("ignores changes while Ultrathink pins the effort and for unknown values", () => {
    const pinned = getComposerTraitSelection(
      "claudeAgent",
      "claude-opus-4-8",
      "Ultrathink:\nGo",
      undefined,
    );
    expect(
      planComposerEffortChange({
        provider: "claudeAgent",
        selection: pinned,
        prompt: "Ultrathink:\nGo",
        value: "low",
      }),
    ).toBeNull();

    const free = getComposerTraitSelection("codex", "gpt-5.5", "", undefined);
    expect(
      planComposerEffortChange({ provider: "codex", selection: free, prompt: "", value: "turbo" }),
    ).toBeNull();
    expect(
      planComposerEffortChange({ provider: "codex", selection: free, prompt: "", value: "" }),
    ).toBeNull();
  });
});

describe("resolveComposerEffortLadderIndex", () => {
  it("follows the selected effort and falls back to the first stop", () => {
    const selection = getComposerTraitSelection("codex", "gpt-5.5", "", {
      reasoningEffort: "high",
    });
    expect(resolveComposerEffortLadderIndex(selection)).toBe(
      selection.effortLevels.findIndex((level) => level.value === "high"),
    );
    expect(resolveComposerEffortLadderIndex({ ...selection, effort: "unknown" })).toBe(0);
  });

  it("rests on the prompt-injected stop while Ultrathink pins the ladder", () => {
    const selection = getComposerTraitSelection(
      "claudeAgent",
      "claude-opus-4-8",
      "Ultrathink:\nGo",
      undefined,
    );
    expect(selection.ultrathinkPromptControlled).toBe(true);
    expect(resolveComposerEffortLadderIndex(selection)).toBe(
      selection.effortLevels.findIndex((level) => level.value === "ultrathink"),
    );
  });
});

describe("CLI-discovered Claude effort", () => {
  it("uses only native levels and rejects the synthetic default from a cached catalog", () => {
    const selection = getComposerTraitSelection(
      "claudeAgent",
      "runtime-fixture-model",
      "",
      { effort: "max" },
      {
        slug: "runtime-fixture-model",
        name: "Runtime fixture",
        supportsThinkingToggle: false,
        supportedReasoningEfforts: [
          { value: "default", label: "Default" },
          { value: "low" },
          { value: "max" },
        ],
        defaultReasoningEffort: "default",
      },
    );
    expect(selection.effortLevels.map((level) => level.value)).toEqual(["low", "max"]);
    expect(selection.defaultEffort).toBe("low");
    expect(selection.effort).toBe("max");
    expect(
      planComposerEffortChange({
        provider: "claudeAgent",
        selection,
        prompt: "",
        value: "default",
      }),
    ).toBeNull();
  });
});

describe("composer trait presentation", () => {
  it("shows generated effort labels while committing unchanged option IDs", () => {
    const selection = getComposerTraitSelection(
      "codex",
      "custom-model",
      "Keep this prompt",
      undefined,
      {
        slug: "custom-model",
        name: "Custom model",
        supportedReasoningEfforts: [{ value: "medium" }, { value: "high" }],
        defaultReasoningEffort: "medium",
      },
    );
    expect(resolveComposerTraitStatusLabel(selection)).toBe("Medium");
    expect(
      planComposerEffortChange({
        provider: "codex",
        selection,
        prompt: "Keep this prompt",
        value: "high",
      }),
    ).toEqual({ kind: "options", patch: { reasoningEffort: "high" } });
  });

  it("preserves explicit provider effort labels and descriptions even when they resemble UI copy", () => {
    const selection = getComposerTraitSelection("codex", "custom-model", "", undefined, {
      slug: "custom-model",
      name: "Custom model",
      supportedReasoningEfforts: [
        { value: "medium", label: "Medium", description: "Provider guidance" },
        { value: "high", label: "chat:effortHigh" },
      ],
      defaultReasoningEffort: "medium",
    });
    expect(selection.effortLevels).toEqual([
      { value: "medium", label: "Medium", description: "Provider guidance", isDefault: true },
      { value: "high", label: "chat:effortHigh" },
    ]);
    const descriptorSelection = getComposerTraitSelection("codex", "custom-model", "", undefined, {
      slug: "custom-model",
      name: "Custom model",
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Provider effort",
          type: "select",
          options: [
            { id: "medium", label: "Provider medium" },
            { id: "high", label: "Provider high" },
          ],
        },
      ],
    });
    expect(descriptorSelection.primarySelectDescriptor?.label).toBe("Provider effort");
    expect(resolveComposerTraitStatusLabel(descriptorSelection)).toBe("Provider medium");
  });

  it("preserves custom overrides beside canonical labels constructed by the Claude adapter", () => {
    const selection = getComposerTraitSelection("claudeAgent", "custom-model", "", undefined, {
      slug: "custom-model",
      name: "Custom model",
      optionDescriptors: [
        {
          id: "effort",
          label: "Reasoning",
          type: "select",
          options: [
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "Provider deep work" },
          ],
        },
      ],
      supportedReasoningEfforts: [
        { value: "medium", label: "Medium" },
        { value: "high", label: "Provider deep work" },
      ],
    });
    expect(selection.effortLevels.find((option) => option.value === "high")?.label).toBe(
      "Provider deep work",
    );
  });

  it("keeps automatic context values and prompt modes", () => {
    const prompt = "Ultrathink:\nKeep this prompt";
    const claude = getComposerTraitSelection("claudeAgent", "claude-opus-4-8", prompt, {
      effort: "low",
    });
    expect(claude.contextWindowOptions[0]).toMatchObject({ value: "auto" });
    expect(
      planComposerEffortCycle({ provider: "claudeAgent", selection: claude, prompt }),
    ).toBeNull();
  });
});

describe("resolveComposerOrderedEffortLadder", () => {
  it("exposes Codex efforts low to high with the current position", () => {
    const selection = getComposerTraitSelection("codex", "gpt-5.5", "", {
      reasoningEffort: "high",
    });

    expect(resolveComposerOrderedEffortLadder(selection)).toEqual({
      levels: [
        expect.objectContaining({ value: "low" }),
        expect.objectContaining({ value: "medium" }),
        expect.objectContaining({ value: "high" }),
        expect.objectContaining({ value: "xhigh" }),
      ],
      index: 2,
    });
  });

  it("uses only Claude's numeric levels for the ladder", () => {
    const selection = getComposerTraitSelection("claudeAgent", "claude-opus-4-8", "", {
      effort: "max",
    });

    expect(
      resolveComposerOrderedEffortLadder(selection)?.levels.map((level) => level.value),
    ).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("fills the xhigh bar while Ultracode is active", () => {
    const selection = getComposerTraitSelection("claudeAgent", "claude-opus-4-8", "", {
      effort: "ultracode",
    });

    expect(resolveComposerOrderedEffortLadder(selection)).toEqual({
      levels: expect.arrayContaining([expect.objectContaining({ value: "xhigh" })]),
      index: 3,
    });
  });

  it("shows OpenCode variants that are canonical effort ids", () => {
    const selection = getComposerTraitSelection("opencode", "acme/model", "", undefined, {
      slug: "acme/model",
      name: "Model",
      optionDescriptors: [
        {
          id: "variant",
          label: "Variant",
          type: "select",
          options: [
            { id: "low", label: "Low", isDefault: true },
            { id: "high", label: "High" },
          ],
        },
      ],
    });

    expect(
      resolveComposerOrderedEffortLadder(selection)?.levels.map((level) => level.value),
    ).toEqual(["low", "high"]);
  });

  it("resolves a persisted OpenCode inner effort to its variant key", () => {
    const runtimeModel: ProviderModelDescriptor = {
      slug: "acme/model",
      name: "Model",
      supportedReasoningEfforts: [
        { value: "fast", label: "Fast", kind: "level", rank: 5, apiEffortValue: "high" },
        { value: "deep", label: "Deep", kind: "level", rank: 6, apiEffortValue: "xhigh" },
      ],
      defaultReasoningEffort: "deep",
    };

    const oldSelection = getComposerTraitSelection(
      "opencode",
      "acme/model",
      "",
      { variant: "high" },
      runtimeModel,
    );
    const newSelection = getComposerTraitSelection(
      "opencode",
      "acme/model",
      "",
      { variant: "deep" },
      runtimeModel,
    );

    expect(oldSelection.effort).toBe("fast");
    expect(oldSelection.reasoningControl.activeValue).toBe("fast");
    expect(newSelection.effort).toBe("deep");
    expect(newSelection.reasoningControl.activeValue).toBe("deep");
  });

  it("sorts legacy canonical levels into ascending order", () => {
    const selection = getComposerTraitSelection("codex", "custom-model", "", undefined, {
      slug: "custom-model",
      name: "Custom model",
      supportedReasoningEfforts: [
        { value: "high", label: "High" },
        { value: "low", label: "Low" },
      ],
      defaultReasoningEffort: "high",
    });

    expect(
      resolveComposerOrderedEffortLadder(selection)?.levels.map((level) => level.value),
    ).toEqual(["low", "high"]);
  });

  it.each([
    [
      "the model has no effort ladder",
      () => getComposerTraitSelection("codex", "custom-model", "", undefined),
    ],
    [
      "Ultrathink controls effort",
      () =>
        getComposerTraitSelection("claudeAgent", "claude-opus-4-8", "Ultrathink:\nFix it", {
          effort: "low",
        }),
    ],
    [
      "a level is not a known effort",
      () =>
        getComposerTraitSelection("codex", "custom-model", "", undefined, {
          slug: "custom-model",
          name: "Custom model",
          supportedReasoningEfforts: [
            { value: "low", label: "Low" },
            { value: "turbo", label: "Turbo" },
          ],
          defaultReasoningEffort: "low",
        }),
    ],
  ])("is null when %s", (_case, buildSelection) => {
    expect(resolveComposerOrderedEffortLadder(buildSelection())).toBeNull();
  });
});

describe("planComposerEffortStep", () => {
  it.each([
    ["low", 1, "medium"],
    ["high", 1, "xhigh"],
    ["high", -1, "medium"],
    ["medium", -1, "low"],
  ] as const)("steps Codex effort from %s by %i to %s", (current, direction, next) => {
    const selection = getComposerTraitSelection("codex", "gpt-5.5", "", {
      reasoningEffort: current,
    });

    expect(planComposerEffortStep({ provider: "codex", selection, prompt: "", direction })).toEqual(
      { kind: "options", patch: { reasoningEffort: next } },
    );
  });

  it.each([
    ["xhigh", 1],
    ["low", -1],
  ] as const)("clamps at %s instead of wrapping", (current, direction) => {
    const selection = getComposerTraitSelection("codex", "gpt-5.5", "", {
      reasoningEffort: current,
    });

    expect(
      planComposerEffortStep({ provider: "codex", selection, prompt: "", direction }),
    ).toBeNull();
  });

  it("stops at Claude's max instead of entering Ultrathink or Ultracode", () => {
    const prompt = "Fix the flaky test";
    const selection = getComposerTraitSelection("claudeAgent", "claude-opus-4-8", prompt, {
      effort: "max",
    });

    expect(
      planComposerEffortStep({ provider: "claudeAgent", selection, prompt, direction: 1 }),
    ).toBeNull();
    expect(
      planComposerEffortStep({ provider: "claudeAgent", selection, prompt, direction: -1 }),
    ).toEqual({ kind: "options", patch: { effort: "xhigh" } });
  });
});

describe("planComposerEffortSetIndex", () => {
  it.each([
    ["low", 3, "xhigh"],
    ["xhigh", 0, "low"],
    ["medium", 2, "high"],
    ["high", 1, "medium"],
  ] as const)("sets Codex effort from %s to level %i (%s)", (current, index, next) => {
    const selection = getComposerTraitSelection("codex", "gpt-5.5", "", {
      reasoningEffort: current,
    });

    expect(planComposerEffortSetIndex({ provider: "codex", selection, prompt: "", index })).toEqual(
      { kind: "options", patch: { reasoningEffort: next } },
    );
  });

  it.each([
    ["the current level", 2],
    ["an index below the ladder", -1],
    ["an index above the ladder", 4],
  ] as const)("does nothing for %s", (_name, index) => {
    const selection = getComposerTraitSelection("codex", "gpt-5.5", "", {
      reasoningEffort: "high",
    });

    expect(
      planComposerEffortSetIndex({ provider: "codex", selection, prompt: "", index }),
    ).toBeNull();
  });

  it("leaves a mode when its underlying level is clicked", () => {
    const selection = getComposerTraitSelection("claudeAgent", "claude-opus-4-8", "", {
      effort: "ultracode",
    });
    const ladder = resolveComposerOrderedEffortLadder(selection);
    const index = ladder?.index ?? -1;

    expect(ladder?.levels[index]?.value).toBe("xhigh");
    expect(
      planComposerEffortSetIndex({ provider: "claudeAgent", selection, prompt: "", index }),
    ).toEqual({ kind: "options", patch: { effort: "xhigh" } });
  });

  it("does nothing for a model without an ordered ladder", () => {
    const selection = getComposerTraitSelection("codex", "custom-model", "", undefined);

    expect(
      planComposerEffortSetIndex({ provider: "codex", selection, prompt: "", index: 0 }),
    ).toBeNull();
  });
});
