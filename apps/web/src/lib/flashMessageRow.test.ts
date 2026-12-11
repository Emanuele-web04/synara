import { afterEach, describe, expect, it, vi } from "vitest";

import { flashMessageRow } from "./flashMessageRow";

function stubDocument(row: unknown) {
  const querySelector = vi.fn(() => row);
  vi.stubGlobal("document", { querySelector });
  vi.stubGlobal("CSS", { escape: (value: string) => value.replaceAll('"', '\\"') });
  return querySelector;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("flashMessageRow", () => {
  it("brings the message's row into view and restarts its flash", () => {
    const steps: string[] = [];
    const row = {
      scrollIntoView: vi.fn(),
      classList: {
        remove: (name: string) => steps.push(`remove ${name}`),
        add: (name: string) => steps.push(`add ${name}`),
      },
      get offsetWidth() {
        steps.push("layout");
        return 0;
      },
    };
    const querySelector = stubDocument(row);

    flashMessageRow('msg-"1"');

    expect(querySelector).toHaveBeenCalledWith('[data-message="msg-\\"1\\""]');
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
    // The layout read between the two is what lets the animation run again.
    expect(steps).toEqual(["remove row--flash", "layout", "add row--flash"]);
  });

  it("does nothing when the message has no row on screen", () => {
    stubDocument(null);
    expect(() => flashMessageRow("gone")).not.toThrow();
  });
});
