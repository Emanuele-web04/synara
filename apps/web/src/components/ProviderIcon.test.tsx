import { PROVIDER_GLYPHS } from "@synara/profile-ui/provider-icon";
import { describe, expect, it } from "vitest";

import { renderStaticMarkup } from "../lib/renderStaticMarkup";

const NOTCH_ISLAND_MAX_ICON_LENGTH = 16_384;

describe.each(["antigravity", "omp"] as const)("%s glyph", (provider) => {
  const Glyph = PROVIDER_GLYPHS[provider];
  const markup = renderStaticMarkup(<Glyph width={32} height={32} aria-hidden />);

  it("does not depend on ids that a hidden copy elsewhere on the page can break", () => {
    expect(markup).toContain("<image");
    expect(markup).not.toContain("url(#");
  });

  it("fits the notch island's icon size limit", () => {
    expect(markup.length).toBeLessThanOrEqual(NOTCH_ISLAND_MAX_ICON_LENGTH);
  });
});
