import "../../../index.css";

import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { MateMascot } from "./Mascot";

describe("MateMascot", () => {
  it("keeps each slot's size outside the kit's `.hb` scope (Settings → Mates lists faces there)", async () => {
    const screen = await render(
      <div data-testid="outside-kit">
        <MateMascot shape="circle" color="blue" size="tile" still />
        <MateMascot shape="circle" color="blue" size="row" still />
        <MateMascot shape="circle" color="blue" size="pill" still />
        <MateMascot shape="circle" color="blue" size="card" still />
      </div>,
    );
    const sizes = [...screen.container.querySelectorAll<HTMLElement>(".hb-mascot")].map((face) => {
      const box = face.getBoundingClientRect();
      return [Math.round(box.width), Math.round(box.height)];
    });
    expect(sizes).toEqual([
      [62, 62],
      [44, 44],
      [22, 22],
      [18, 18],
    ]);
  });
});
