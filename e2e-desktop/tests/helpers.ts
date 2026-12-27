import { expect } from "e2e";

type Screen = any;

async function tapIfVisible(screen: Screen, name: string, timeout = 2500): Promise<boolean> {
  try {
    const loc = screen.getByRole("button", name, { exact: false }).first();
    await expect(loc).toBeVisible({ timeout });
    await loc.tap();
    return true;
  } catch {
    return false;
  }
}

/**
 * Dismisses every onboarding/notification dialog that can cover the workspace:
 * the intro carousel, the feature tour, the project-import prompt and the
 * provider-update notice. Safe to call when none of them is present.
 */
export async function dismissOverlays(screen: Screen, browser?: any): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    let acted = false;
    acted = (await tapIfVisible(screen, "Skip intro")) || acted;
    acted = (await tapIfVisible(screen, "Close tour")) || acted;
    acted = (await tapIfVisible(screen, "Not now", 1500)) || acted;
    // The provider-update notice has no close button of its own: Escape dismisses it.
    if (browser) {
      try {
        await expect(
          screen.getByRole("button", "Review updates", { exact: false }).first(),
        ).toBeVisible({ timeout: 1200 });
        await browser.keyboard.press("Escape");
        await new Promise((r) => setTimeout(r, 700));
        acted = true;
      } catch {}
    }
    if (!acted) break;
    await new Promise((r) => setTimeout(r, 600));
  }
}

/** Opens the app and waits until the workspace shell (thread navigation) is up, overlays dismissed. */
export async function openWorkspace(app: any, screen: Screen, browser?: any): Promise<void> {
  await app.open();
  await new Promise((r) => setTimeout(r, 9000));
  await dismissOverlays(screen, browser);
  await expect(screen.getByRole("navigation", "Primary", { exact: false }).first()).toBeVisible({
    timeout: 60000,
  });
}

/** Opens the settings modal through the command palette, the way a user does. */
export async function openSettings(screen: Screen, browser: any): Promise<void> {
  const search = screen.getByRole("button", "Search", { exact: true }).first();
  await expect(search).toBeVisible({ timeout: 15000 });
  await search.tap();
  await new Promise((r) => setTimeout(r, 1500));
  await browser.keyboard.type("settings");
  await new Promise((r) => setTimeout(r, 1200));
  const option = screen.getByRole("option", "Settings", { exact: true }).first();
  await expect(option).toBeVisible({ timeout: 8000 });
  await option.tap();
  await new Promise((r) => setTimeout(r, 2000));
}
