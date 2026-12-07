// Oversized fenced blocks retain their source without synchronous highlighting.
import { render } from "vitest-browser-react";
import { describe, expect, it, vi } from "vitest";

const seams = vi.hoisted(() => ({ copy: vi.fn(async (_text: string) => undefined) }));
vi.mock("../hooks/useCopyToClipboard", () => ({
  copyTextToClipboard: seams.copy,
  useCopyToClipboard: () => ({ copyToClipboard: seams.copy, isCopied: false }),
}));

import { MAX_SYNTAX_HIGHLIGHT_INPUT_CHARS } from "../lib/syntaxHighlighting";
import ChatMarkdown from "./ChatMarkdown";

it("shows new streaming code while the next worker result is pending", async () => {
  const initialCode = "const highlighted = 42;";
  const currentLine = "const currentLine = 43;";
  const nextCode = `${initialCode}\n${currentLine}`;
  const block = (code: string) => `\`\`\`javascript\n${code}\n\`\`\``;
  const readHighlighted = () =>
    document.querySelector(".chat-markdown-codeblock pre.shiki")?.textContent;
  const screen = await render(
    <ChatMarkdown text={block(initialCode)} cwd={undefined} isStreaming />,
  );
  const realPostMessage = Worker.prototype.postMessage;
  let releasePendingResult: (() => void) | undefined;
  try {
    await expect.poll(readHighlighted).toContain(initialCode);
    const postMessage = vi.spyOn(Worker.prototype, "postMessage").mockImplementationOnce(function (
      this: Worker,
      message: unknown,
    ) {
      releasePendingResult = () => realPostMessage.call(this, message);
    });
    try {
      await screen.rerender(
        <ChatMarkdown text={block(nextCode)} cwd={undefined} isStreaming findQuery="currentLine" />,
      );

      await expect
        .poll(() => postMessage.mock.calls[0]?.[0])
        .toMatchObject({ code: `${nextCode}\n` });
      expect(document.querySelector(".chat-markdown-codeblock pre")?.textContent).toContain(
        nextCode,
      );
      expect(document.querySelector("[data-chat-find-match]")?.textContent).toBe("currentLine");
    } finally {
      postMessage.mockRestore();
      releasePendingResult?.();
    }
    await expect.poll(readHighlighted).toContain(currentLine);
  } finally {
    await screen.unmount();
  }
});

describe("ChatMarkdown highlighting size limit", () => {
  it.each([false, true])(
    "keeps oversized source, find and copy intact (streaming=%s)",
    async (isStreaming) => {
      const screen = await render(
        <ChatMarkdown
          text={`\`\`\`javascript\nconst answer = ${isStreaming ? 43 : 42};\n\`\`\``}
          cwd={undefined}
          isStreaming={false}
        />,
      );
      await expect
        .poll(() => document.querySelector(".chat-markdown-codeblock pre.shiki")?.textContent, {
          timeout: 5000,
        })
        .toContain("const answer");
      seams.copy.mockClear();
      const code = `// ${"x".repeat(MAX_SYNTAX_HIGHLIGHT_INPUT_CHARS)}\nneedle final line`;
      await screen.rerender(
        <ChatMarkdown
          text={`\`\`\`javascript\n${code}\n\`\`\``}
          cwd={undefined}
          isStreaming={isStreaming}
          findQuery="needle"
        />,
      );
      await expect
        .poll(
          () =>
            document.querySelector(".chat-markdown-codeblock pre")?.textContent?.trimEnd().length,
        )
        .toBe(code.length);
      expect(document.querySelector(".chat-markdown-codeblock pre.shiki")).toBeNull();
      expect(document.querySelector("[data-chat-find-match]")?.textContent).toBe("needle");
      await screen.getByRole("button", { name: "Copy code", exact: true }).click();
      expect(seams.copy.mock.calls[0]?.[0] === `${code}\n`).toBe(true);
      await screen.getByRole("button", { name: "Enable soft wrap", exact: true }).click();
      expect(document.querySelector(".chat-markdown-codeblock")?.getAttribute("data-wrap")).toBe(
        "true",
      );
      await screen.unmount();
    },
  );
});
