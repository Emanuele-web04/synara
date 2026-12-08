import "../index.css";

import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { ChatShell } from "./ChatShell";

const settings = vi.hoisted(() => ({
  showAsciiBackground: true,
  emptyChatBackdropStyle: "gradient",
  emptyChatBackdropIntensity: 10,
}));

vi.mock("~/appSettings", () => ({ useAppSettings: () => ({ settings }) }));

it("renders a still atmosphere in the shell chrome and respects backdrop settings", async () => {
  const screen = await render(<ChatShell showAtmosphere />);
  try {
    const shell = document.querySelector<HTMLElement>("[data-sidebar-layout=rail]")!;
    const atmosphere = shell.querySelector<HTMLElement>("[data-shell-atmosphere]")!;
    const backdrop = atmosphere.firstElementChild!;
    await expect.poll(() => getComputedStyle(backdrop).opacity, { timeout: 3_000 }).toBe("0.1");
    expect(shell).not.toHaveAttribute("data-empty-chat-backdrop-host");
    expect(atmosphere.querySelector("[data-empty-chat-backdrop]")).toBeNull();
    expect(getComputedStyle(atmosphere).pointerEvents).toBe("none");

    const { left, top, width, height } = atmosphere.getBoundingClientRect();
    // Give Chromium a hit target so it verifies the actual CSS clip.
    atmosphere.style.pointerEvents = "auto";
    atmosphere.style.zIndex = "100";
    try {
      expect(document.elementFromPoint(left + width / 2, top + height / 2)).not.toBe(atmosphere);
      expect(document.elementFromPoint(left + width / 2, top + 2)).toBe(atmosphere);
      expect(document.elementFromPoint(left + 2, top + height / 2)).toBe(atmosphere);
      expect(document.elementFromPoint(left + width - 1, top + height / 2)).toBe(atmosphere);
      expect(document.elementFromPoint(left + width / 2, top + height - 1)).toBe(atmosphere);
    } finally {
      atmosphere.style.removeProperty("pointer-events");
      atmosphere.style.removeProperty("z-index");
    }

    settings.showAsciiBackground = false;
    await screen.rerender(<ChatShell key="disabled-backdrop" showAtmosphere />);
    expect(document.querySelector("[data-shell-atmosphere]")).toBeNull();

    settings.showAsciiBackground = true;
    await screen.rerender(<ChatShell />);
    expect(document.querySelector("[data-shell-atmosphere]")).toBeNull();
  } finally {
    screen.unmount();
  }
});
