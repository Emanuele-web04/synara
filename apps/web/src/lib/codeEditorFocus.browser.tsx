import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { isCodeEditorFocused } from "./codeEditorFocus";

function FocusProbe() {
  const [focused, setFocused] = useState(() => isCodeEditorFocused());
  return (
    <div>
      <div
        data-synara-code-editor=""
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      >
        <textarea aria-label="code editor" />
      </div>
      <input aria-label="plain field" onFocus={() => setFocused(false)} />
      <output aria-label="editor focus">{focused ? "editor" : "elsewhere"}</output>
    </div>
  );
}

describe("isCodeEditorFocused", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("reports focus inside a marked editor host only", async () => {
    const screen = await render(<FocusProbe />);
    try {
      await page.getByLabelText("code editor").click();
      await expect.element(page.getByLabelText("editor focus")).toHaveTextContent("editor");
      expect(isCodeEditorFocused()).toBe(true);

      await page.getByLabelText("plain field").click();
      await expect.element(page.getByLabelText("editor focus")).toHaveTextContent("elsewhere");
      expect(isCodeEditorFocused()).toBe(false);

      (document.activeElement as HTMLElement).blur();
      expect(isCodeEditorFocused()).toBe(false);
    } finally {
      await screen.unmount();
    }
  });
});
