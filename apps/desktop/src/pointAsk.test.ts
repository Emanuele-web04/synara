import type { DesktopAppSnapCapture, DesktopPointAskEvent } from "@synara/contracts";
import { pointAskFrameName } from "@synara/shared/pointAsk";
import type { BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";

import {
  DesktopPointAsk,
  POINT_ASK_PANEL_WIDTH,
  placePointAskPanel,
  pointAskPanelBounds,
} from "./pointAsk";

const workArea = { x: 0, y: 25, width: 1440, height: 875 };

describe("pointAskPanelBounds", () => {
  it("opens below the pointer, the card's edge just left of it", () => {
    const bounds = pointAskPanelBounds(placePointAskPanel({ x: 400, y: 200 }, workArea), 120);
    expect(bounds).toEqual({ x: 372, y: 210, width: POINT_ASK_PANEL_WIDTH, height: 120 });
  });

  it("grows upward from the pointer near the bottom and stays on screen", () => {
    const placement = placePointAskPanel({ x: 1430, y: 860 }, workArea);
    expect(placement.above).toBe(true);
    const bounds = pointAskPanelBounds(placement, 300);
    expect(bounds.y + bounds.height).toBe(850);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1432);
  });
});

function service() {
  const sent: DesktopPointAskEvent[] = [];
  const captures: { requestId: string; pointer: { x: number; y: number }; settle: () => void }[] =
    [];
  let trigger: (() => void) | null = null;
  const register = vi.fn((_accelerator: string, callback: () => void) => {
    trigger = callback;
    return true;
  });
  const options = {
    shortcuts: { register, unregister: vi.fn() },
    cursor: () => ({ x: 400, y: 200 }),
    workAreaAt: () => workArea,
    capture: (requestId: string, pointer: { x: number; y: number }) =>
      new Promise<DesktopAppSnapCapture>((_resolve, reject) => {
        captures.push({ requestId, pointer, settle: () => reject(new Error("cancelled")) });
      }),
    select: vi.fn<(id: string) => Promise<DesktopAppSnapCapture>>(),
    cancelCapture: vi.fn(),
    send: (event: DesktopPointAskEvent) => {
      sent.push(event);
      return true;
    },
    setRendererAwake: vi.fn(),
    showSynara: vi.fn(),
  };
  const pointAsk = new DesktopPointAsk(options);
  return { pointAsk, options, sent, captures, press: () => trigger?.() };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("DesktopPointAsk", () => {
  it("opens an ask at the pointer and accepts only that ask's panel", async () => {
    const { pointAsk, sent, captures, press, options } = service();
    expect(pointAsk.setEnabled(true)).toMatchObject({ enabled: true, registered: true });
    press();
    await settled();
    const opened = sent[0];
    expect(opened?.type).toBe("opened");
    expect(captures[0]?.pointer).toEqual({ x: 400, y: 200 });
    expect(options.setRendererAwake).toHaveBeenLastCalledWith(true);
    expect(pointAsk.acceptsPanel(pointAskFrameName(opened!.requestId))).toBe(true);
    expect(pointAsk.acceptsPanel(pointAskFrameName("someone-else"))).toBe(false);
  });

  it("starts a replacing ask's capture only once the cancelled one lets go", async () => {
    const { pointAsk, sent, captures, press, options } = service();
    pointAsk.setEnabled(true);
    press();
    await settled();
    press();
    await settled();
    expect(options.cancelCapture).toHaveBeenCalledWith(sent[0]!.requestId);
    expect(captures).toHaveLength(1);
    captures[0]!.settle();
    await settled();
    expect(captures.map((capture) => capture.requestId)).toEqual([
      sent[0]!.requestId,
      sent[1]!.requestId,
    ]);
    // The cancelled ask's failure never reaches the renderer.
    expect(sent.map((event) => event.type)).toEqual(["opened", "opened"]);
  });

  it("restores the draft panel on Escape and never revives a dismissed picker", async () => {
    const { pointAsk, options, sent, press, captures } = service();
    pointAsk.setEnabled(true);
    press();
    await settled();
    captures[0]!.settle();
    await settled();
    const id = sent[0]!.requestId;
    const panel = {
      setAlwaysOnTop: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
      once: vi.fn(),
      hide: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      close: vi.fn(),
      isDestroyed: () => false,
      isVisible: () => true,
    };
    pointAsk.attachPanel(panel as unknown as BrowserWindow, pointAskFrameName(id));
    options.select.mockRejectedValueOnce(
      Object.assign(new Error("cancelled"), { code: "selection_cancelled" }),
    );
    expect(await pointAsk.select(id)).toEqual({ type: "cancelled" });
    expect(panel.hide).toHaveBeenCalledOnce();
    expect(panel.show).toHaveBeenCalledOnce();

    options.select.mockImplementationOnce((id) => options.capture(id, options.cursor()));
    const selection = pointAsk.select(id);
    await settled();
    const pickerId = captures[1]!.requestId;
    expect(pickerId).not.toBe(id);
    pointAsk.dismiss(id);
    expect(options.cancelCapture).toHaveBeenCalledWith(pickerId);
    captures[1]!.settle();
    await selection;
    expect(panel.show).toHaveBeenCalledOnce();
  });

  it("releases the old shortcut and reports a conflict on the replacement", () => {
    const { pointAsk, options } = service();
    pointAsk.setEnabled(true);
    options.shortcuts.register.mockReturnValueOnce(false);
    expect(pointAsk.setEnabled(true, "Alt+Shift+Space")).toMatchObject({
      registered: false,
      accelerator: "Alt+Shift+Space",
    });
    expect(options.shortcuts.unregister).toHaveBeenCalledExactlyOnceWith("Alt+Space");
    pointAsk.dispose();
    expect(options.shortcuts.unregister).toHaveBeenCalledTimes(1);
  });

  it("lets the shortcut go and ends the ask when turned off", () => {
    const { pointAsk, press, options } = service();
    pointAsk.setEnabled(true);
    press();
    expect(pointAsk.setEnabled(false)).toMatchObject({ enabled: false, registered: false });
    expect(options.shortcuts.unregister).toHaveBeenCalledWith("Alt+Space");
    expect(options.setRendererAwake).toHaveBeenLastCalledWith(false);
  });
});
