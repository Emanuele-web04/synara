import type { ProviderModelDescriptor } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  currentDevinPairing,
  devinPairingDisplayLabel,
  getDevinPairingModel,
  resolveCanonicalDevinPairingVariant,
  resolveDevinPairingModelValue,
} from "./devinFusionPairing.ts";

const fusionRuntimeModel: ProviderModelDescriptor = {
  slug: "fusion",
  name: "Fusion",
  modelVariants: [
    {
      model: "fusion-claude-opus-5-5-medium-sidekick-swe-2-medium",
      label: "Fusion (Claude Opus 5.5 Medium + SWE-2 Medium)",
    },
    {
      model: "fusion-claude-opus-5-5-medium-fast-sidekick-swe-2-medium",
      label: "Fusion (Claude Opus 5.5 Medium Fast + SWE-2 Medium)",
    },
    {
      model: "fusion-claude-opus-5-5-high-sidekick-swe-2-medium",
      label: "Fusion (Claude Opus 5.5 High + SWE-2 Medium)",
    },
    {
      model: "fusion-claude-opus-5-5-high-fast-sidekick-swe-2-medium",
      label: "Fusion (Claude Opus 5.5 High Fast + SWE-2 Medium)",
    },
    {
      model: "fusion-gpt-6-2-astra-high-sidekick-gpt-6-luna-high",
      label: "Fusion (GPT-6.2 Astra High Thinking + GPT-6 Luna High)",
    },
    {
      model: "fusion-gpt-6-2-astra-high-ultrafast-sidekick-gpt-6-luna-high",
      label: "Fusion (GPT-6.2 Astra High Thinking Ultrafast + GPT-6 Luna High)",
    },
  ],
};

describe("getDevinPairingModel", () => {
  it("parses canonical and legacy matrix variants structurally", () => {
    const pairing = getDevinPairingModel(fusionRuntimeModel);
    expect(pairing?.canonicalVariants.map((variant) => variant.uid)).toEqual([
      "fusion-claude-opus-5-5-medium-sidekick-swe-2-medium",
      "fusion-gpt-6-2-astra-high-sidekick-gpt-6-luna-high",
    ]);
    expect(pairing?.leads).toEqual([
      { value: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { value: "gpt-6-2-astra", label: "GPT-6.2 Astra" },
    ]);
    expect(
      pairing &&
        devinPairingDisplayLabel(pairing, {
          lead: "gpt-6-2-astra",
          sidekick: "gpt-6-luna-high",
        }),
    ).toBe("GPT-6.2 Astra + GPT-6 Luna High");
  });

  it("rejects non-pairing families", () => {
    expect(
      getDevinPairingModel({
        slug: "swe-2.1",
        name: "SWE",
        modelVariants: [{ model: "swe-2-1-medium" }],
      }),
    ).toBeNull();
  });
});

describe("canonical pairing resolution", () => {
  it("selects exact lead+sidekick canonical values and falls back within the advertised list", () => {
    const pairing = getDevinPairingModel(fusionRuntimeModel);
    expect(
      pairing &&
        resolveDevinPairingModelValue(pairing, {
          lead: "gpt-6-2-astra",
          sidekick: "gpt-6-luna-high",
        }),
    ).toBe("fusion-gpt-6-2-astra-high-sidekick-gpt-6-luna-high");
    expect(pairing && resolveDevinPairingModelValue(pairing, { lead: "missing" })).toBe(
      "fusion-claude-opus-5-5-medium-sidekick-swe-2-medium",
    );
  });

  it("migrates legacy effort/speed matrix pins to the same canonical pairing", () => {
    expect(
      resolveCanonicalDevinPairingVariant(
        fusionRuntimeModel,
        "fusion-claude-opus-5-5-high-fast-sidekick-swe-2-medium",
      ),
    ).toBe("fusion-claude-opus-5-5-medium-sidekick-swe-2-medium");
    const pairing = getDevinPairingModel(fusionRuntimeModel);
    const selection =
      pairing &&
      currentDevinPairing(pairing, {
        modelVariant: "fusion-claude-opus-5-5-high-fast-sidekick-swe-2-medium",
      });
    expect(selection?.legacyUid).toBe("fusion-claude-opus-5-5-high-fast-sidekick-swe-2-medium");
    expect(selection?.model).toBe("fusion-claude-opus-5-5-medium-sidekick-swe-2-medium");
  });
});
