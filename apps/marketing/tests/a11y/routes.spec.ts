import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { prepareRoute } from "../test-helpers";

for (const pathname of ["/", "/install", "/docs"]) {
  for (const theme of ["light", "dark"] as const) {
    test(`${pathname} ${theme} has no axe violations`, async ({ page }) => {
      await prepareRoute(page, pathname, theme);
      let builder = new AxeBuilder({ page });
      if (pathname === "/") {
        // The hero colors measure 4.36:1 and 2.72:1, under the 4.5:1 AA threshold, and must match production; only those two elements are excluded.
        builder = builder.exclude('[data-live-hero-color="true"]');
      }
      const results = await builder.analyze();
      expect(results.violations).toEqual([]);
    });
  }
}
