import "../../../index.css";
import "../kit/holobot.css";
import "./newMate.css";

import { useState } from "react";
import { page, userEvent } from "vitest/browser";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { ComputerStep } from "./NewMateDialog";

const computers = [
  { id: "local", label: "This computer", detail: "Studio", available: true },
  { id: "off", label: "Laptop", detail: "Unavailable", available: false, reconnectable: true },
  { id: "mini", label: "Mac mini", detail: "Connected", available: true },
] as never;

function Harness() {
  const [value, setValue] = useState("local");
  return (
    <div className="hb">
      <ComputerStep computers={computers} localId="local" value={value} onChange={setValue} />
    </div>
  );
}

describe("ComputerStep", () => {
  it("moves the pick with the arrow keys, skipping a computer that cannot take a mate", async () => {
    await render(<Harness />);
    const radios = page.getByRole("radio");
    const local = radios.nth(0);
    const mini = radios.nth(2);
    await expect.element(local).toHaveAttribute("aria-checked", "true");
    await expect.element(local).toHaveAttribute("tabindex", "0");
    await expect.element(mini).toHaveAttribute("tabindex", "-1");

    (local.element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(mini).toHaveAttribute("aria-checked", "true");
    await expect.element(mini).toHaveFocus();

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(local).toHaveAttribute("aria-checked", "true");
    await expect.element(local).toHaveFocus();
  });
});
