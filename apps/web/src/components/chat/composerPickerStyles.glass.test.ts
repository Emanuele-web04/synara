// FILE: composerPickerStyles.glass.test.ts
// Purpose: Pins the shell surfaces to the liquid-glass primitives. A popup that quietly
//          returns to a flat `bg-popover/70` pane would still look right on a solid page and
//          fail the AA floor over real transcript content, so the classes are asserted here.
// Layer: UI styling — guardrail
// Exports: none

import { describe, expect, it } from "vitest";

import {
  APP_TOOLTIP_SURFACE_CLASS_NAME,
  APP_TRANSLUCENT_POPUP_SURFACE_CLASS_NAME,
  COMPOSER_COMMAND_MENU_SURFACE_CLASS_NAME,
  COMPOSER_INPUT_SURFACE_CLASS_NAME,
  COMPOSER_SURFACE_SHADOW_CLASS_NAME,
  ENVIRONMENT_PANEL_SURFACE_CLASS_NAME,
} from "./composerPickerStyles";
import { buildThemeCssVariables, DEFAULT_THEME_STATE, resolveThemePack } from "~/theme/theme.logic";

describe("liquid glass adoption on shell surfaces", () => {
  it("builds every floating overlay from the glass primitive", () => {
    for (const className of [
      APP_TRANSLUCENT_POPUP_SURFACE_CLASS_NAME,
      APP_TOOLTIP_SURFACE_CLASS_NAME,
      COMPOSER_COMMAND_MENU_SURFACE_CLASS_NAME,
      ENVIRONMENT_PANEL_SURFACE_CLASS_NAME,
    ]) {
      expect(className).toContain("lg-glass");
      // The blur belongs to `.lg-glass::before`: backdrop-filter on the element itself would
      // make it a containing block and clip anchored pickers.
      expect(className).not.toContain("backdrop-blur");
      expect(className).not.toMatch(/\bbg-popover\//);
    }
  });

  it("keeps the composer on the raised glass chrome", () => {
    expect(COMPOSER_INPUT_SURFACE_CLASS_NAME).toContain("chat-composer-surface");
    expect(COMPOSER_SURFACE_SHADOW_CLASS_NAME).toBe("lg-depth-raised");
    expect(COMPOSER_INPUT_SURFACE_CLASS_NAME).not.toContain("shadow-[0_4px_18px");
  });

  it("keeps the overlay fill at or above the AA opacity floor", () => {
    for (const variant of ["light", "dark"] as const) {
      const { variables } = buildThemeCssVariables(
        resolveThemePack(DEFAULT_THEME_STATE, variant),
        variant,
      );
      const match = /var\(--popover\) (\d+)%/.exec(variables["--app-overlay-surface"]!);
      expect(match, variables["--app-overlay-surface"]).not.toBeNull();
      expect(Number(match![1])).toBeGreaterThanOrEqual(85);
    }
  });
});
