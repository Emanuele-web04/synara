import "../../index.css";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { EmptyChatBackdrop, measureQuietZones } from "./EmptyChatBackdrop";

it("restores the still Temple image after hiding the pane during a ripple", async () => {
  const backdropProps = { style: "temple", intensity: 100 } as const;
  const screen = await render(
    <div data-testid="pane" style={{ position: "relative", width: 480, height: 320 }}>
      <EmptyChatBackdrop {...backdropProps} />
    </div>,
  );
  try {
    const pane = page.getByTestId("pane").element() as HTMLElement;
    const backdrop = pane.querySelector("[data-empty-chat-backdrop]")!;
    const canvas = backdrop.querySelector("canvas")!;
    await expect.poll(() => getComputedStyle(backdrop).opacity, { timeout: 3_000 }).toBe("1");
    const still = canvas.toDataURL();
    await page.getByTestId("pane").click({ position: { x: 200, y: 170 } });
    await expect.poll(() => canvas.toDataURL() === still).toBe(false);

    pane.style.visibility = "hidden";
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    pane.style.visibility = "visible";
    await expect.poll(() => canvas.toDataURL() === still, { timeout: 4_000 }).toBe(true);
  } finally {
    screen.unmount();
  }
});

it("keeps clear zones for the landing on it, not for landings in a moving subtree", async () => {
  const screen = await render(
    <div data-testid="host" style={{ position: "relative", width: 480, height: 320 }}>
      <div data-empty-chat-backdrop-quiet="">
        <h2 style={{ width: 120, height: 30 }}>Own heading</h2>
      </div>
      {/* Synara Infinity's world layer: its panes' landings move over the backdrop. */}
      <div data-empty-chat-backdrop-ignore="">
        <div data-empty-chat-backdrop-quiet="">
          <h2 style={{ width: 120, height: 30 }}>Pane heading</h2>
        </div>
        <div data-empty-landing-controls="true" style={{ width: 100, height: 20 }} />
      </div>
    </div>,
  );
  try {
    const host = page.getByTestId("host").element() as HTMLElement;
    const zones = measureQuietZones(host, host.getBoundingClientRect());
    expect(zones).toHaveLength(1);
    expect(zones[0]!.width).toBe(120);
    expect(zones[0]!.top).toBe(0);
  } finally {
    screen.unmount();
  }
});
