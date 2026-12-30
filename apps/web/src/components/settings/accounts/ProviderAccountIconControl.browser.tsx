import "../../../index.css";

import { useState } from "react";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { ProviderAccountIconControl } from "./ProviderAccountIconControl";

it("imports a local PNG and lets the user restore the default icon", async () => {
  const onChange = vi.fn<(iconDataUrl: string | null) => void>();
  function Harness() {
    const [value, setValue] = useState<string>();
    return (
      <ProviderAccountIconControl
        value={value}
        onChange={async (iconDataUrl) => {
          onChange(iconDataUrl);
          setValue(iconDataUrl ?? undefined);
        }}
      />
    );
  }

  const screen = await render(<Harness />);
  try {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQOhr3HwAElwJF/XRl9gAAAABJRU5ErkJggg==";
    const data = new DataTransfer();
    data.items.add(
      new File([Uint8Array.from(atob(png), (character) => character.charCodeAt(0))], "icon.png", {
        type: "image/png",
      }),
    );
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));

    const remove = page.getByRole("button", { name: "Remove icon" });
    await expect.element(remove).toBeEnabled();
    expect(onChange).toHaveBeenLastCalledWith(expect.stringMatching(/^data:image\/png;base64,/));
    await remove.click();
    expect(onChange).toHaveBeenLastCalledWith(null);
    await expect.element(remove).not.toBeInTheDocument();
  } finally {
    await screen.unmount();
  }
});
