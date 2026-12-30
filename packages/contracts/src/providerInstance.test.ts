import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { ProviderInstanceConfigMap } from "./providerInstance";

const providerInstancesCodec = Schema.toCodecJson(ProviderInstanceConfigMap);

describe("ProviderInstanceConfigMap JSON codec", () => {
  it("preserves provider launch config when settings cross the JSON boundary", () => {
    const providerInstances = {
      claude_work: {
        driver: "claudeAgent",
        displayName: "Work Claude",
        config: { homePath: "/accounts/work", cliAlias: "claude-work" },
      },
    };
    const wire = JSON.parse(
      JSON.stringify(Schema.encodeUnknownSync(providerInstancesCodec)(providerInstances)),
    );

    expect(wire).toEqual(providerInstances);
    expect(Schema.decodeUnknownSync(providerInstancesCodec)(wire)).toEqual(providerInstances);
  });

  it("round-trips an account PNG and rejects other icon sources", () => {
    const iconDataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQOhr3HwAElwJF/XRl9gAAAABJRU5ErkJggg==";
    const instances = { codex_work: { driver: "codex", iconDataUrl, hideAccountName: true } };
    const encoded = Schema.encodeUnknownSync(providerInstancesCodec)(instances);
    expect(Schema.decodeUnknownSync(providerInstancesCodec)(encoded)).toEqual(instances);
    const isProviderInstances = Schema.is(ProviderInstanceConfigMap);
    for (const invalid of [
      "https://example.com/icon.png",
      "data:image/svg+xml;base64,PHN2Zy8+",
      "data:image/png;base64,PHN2Zy8+",
      iconDataUrl.replace("AAAAEAAAAB", "AAADEAAAAB"),
      iconDataUrl.replace("==", "AAAA".repeat(4_096)),
    ]) {
      expect(isProviderInstances({ codex_work: { driver: "codex", iconDataUrl: invalid } })).toBe(
        false,
      );
    }
  });
});
