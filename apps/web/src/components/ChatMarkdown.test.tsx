import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@pierre/diffs", () => ({
  getFiletypeFromFileName: (fileName: string) => (fileName.endsWith(".ts") ? "ts" : "text"),
  getSharedHighlighter: () =>
    Promise.resolve({
      codeToHtml(code: string) {
        return `<pre class="shiki"><code>${code}</code></pre>`;
      },
    }),
}));

vi.mock("../hooks/useTheme", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}));

const HEAVY_MODULE_TEST_TIMEOUT_MS = 30_000;

function renderWithQueryClient(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderToStaticMarkup(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

async function renderMarkdown(text: string, cwd = "C:\\Users\\LENOVO\\synara") {
  const { default: ChatMarkdown } = await import("./ChatMarkdown");

  return renderWithQueryClient(<ChatMarkdown text={text} cwd={cwd} isStreaming={false} />);
}

async function renderAutoDirectionMarkdown(text: string) {
  const { default: ChatMarkdown } = await import("./ChatMarkdown");

  return renderWithQueryClient(
    <ChatMarkdown text={text} cwd={undefined} isStreaming={false} directionMode="auto-blocks" />,
  );
}

async function renderUserMarkdown(text: string) {
  const { default: ChatMarkdown } = await import("./ChatMarkdown");

  return renderWithQueryClient(
    <ChatMarkdown text={text} cwd={undefined} isStreaming={false} variant="user" />,
  );
}

async function renderMarkdownWithThreadOpener(text: string) {
  const { default: ChatMarkdown } = await import("./ChatMarkdown");

  return renderWithQueryClient(
    <ChatMarkdown text={text} cwd={undefined} isStreaming={false} onOpenThread={() => {}} />,
  );
}

describe("streamingCodeHighlightIntervalMs", () => {
  it(
    "keeps the base cadence for small blocks and stretches it with block size",
    async () => {
      const { streamingCodeHighlightIntervalMs } = await import("./ChatMarkdown");
      expect(streamingCodeHighlightIntervalMs(0)).toBe(160);
      expect(streamingCodeHighlightIntervalMs(8_000)).toBe(160);
      expect(streamingCodeHighlightIntervalMs(44_000)).toBe(580);
      expect(streamingCodeHighlightIntervalMs(80_000)).toBe(1_000);
      expect(streamingCodeHighlightIntervalMs(500_000)).toBe(1_000);
    },
    HEAVY_MODULE_TEST_TIMEOUT_MS,
  );
});

describe("ChatMarkdown", () => {
  it("gives a block its direction from its dominant script, not its first word", async () => {
    const persian = await renderAutoDirectionMarkdown(
      "netkeep وقتی یک rule از نوع `*.github.com` را ارزیابی می‌کند، یک رشته را با نام آن جریان مقایسه می‌کند.",
    );

    expect(persian).toContain('data-direction-mode="auto-blocks"');
    expect(persian).toContain('dir="rtl"');
    expect(persian).toContain('<p dir="rtl">');
    expect(persian).toContain('<code dir="ltr">*.github.com</code>');

    const english = await renderAutoDirectionMarkdown("Run `bun run test` before you push.");
    expect(english).toContain('<p dir="ltr">');
  });

  it("keeps Persian and English paragraphs in one message on their own sides", async () => {
    const markup = await renderAutoDirectionMarkdown(
      "این پاراگراف فارسی است و باید راست‌چین بماند.\n\nThis paragraph is English and should stay left aligned.",
    );

    expect(markup).toContain('<p dir="rtl">');
    expect(markup).toContain('<p dir="ltr">');
  });

  it("keeps Latin-first list items and bold labels inside a Persian message RTL", async () => {
    const markup = await renderAutoDirectionMarkdown(
      "- **Stripe، Linear، GitHub:** حالت خالی معمولاً یک جمله و یک دکمه است.\n- **Airbnb و Material Design:** حالت خالی باید کوتاه و عملی باشد.",
    );

    expect(markup).toContain('<ul dir="rtl">');
    expect(markup).toContain('<li dir="rtl">');
  });

  it("keeps table columns in source order while cells resolve their own direction", async () => {
    const markup = await renderAutoDirectionMarkdown(
      "این یک پیام فارسی است.\n\n| بررسی | نتیجه |\n| --- | --- |\n| `cargo test` | پاک |",
    );

    expect(markup).toMatch(/<table[^>]*dir="ltr"/);
    expect(markup).toMatch(/<th[^>]*dir="rtl"/);
    expect(markup).toMatch(/<td[^>]*dir=/);
  });

  it("leaves direction untouched for consumers that do not opt in", async () => {
    const markup = await renderMarkdown("سلام دنیا");

    expect(markup).not.toContain("data-direction-mode");
    expect(markup).not.toContain('dir="rtl"');
    expect(markup).not.toContain('dir="ltr"');
  });

  it("renders GitHub alert blockquotes with a title and strips the marker", async () => {
    const markup = await renderMarkdown("> [!NOTE]\n> **Medium Risk**\n> Details");

    expect(markup).toContain('data-github-alert="note"');
    expect(markup).toContain('class="markdown-alert-title"');
    expect(markup).toContain(">Note</p>");
    expect(markup).not.toContain("[!NOTE]");
    expect(markup).toContain("<strong>Medium Risk</strong>");
  });

  it("renders <br> tags as line breaks instead of literal text", async () => {
    const markup = await renderMarkdown(
      "One<br>two<BR/>three\n\n| a |\n| - |\n| x<br />y |\n\nDone.\n\n<br>",
    );

    expect(markup).not.toContain("&lt;br");
    expect(markup).toContain("One<br/>\ntwo<br/>\nthree");
    expect(markup).toContain("x<br/>\ny");
    expect(markup).toMatch(/<p>Done\.<\/p><\/div>$/);
  });

  it("keeps raw HTML escaped unless an authored preview opts in", async () => {
    const escaped = await renderMarkdown("<details><summary>More</summary>text</details>");
    expect(escaped).toContain("&lt;details&gt;");
    expect(await renderUserMarkdown("<details>user HTML</details>")).toContain("&lt;details&gt;");

    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const rendered = renderWithQueryClient(
      <ChatMarkdown
        text="<details><summary>More</summary>text</details>"
        cwd={undefined}
        isStreaming={false}
        parseHtml
      />,
    );
    expect(rendered).toContain("<details>");
    expect(rendered).toContain("<summary>More</summary>");
    expect(rendered).not.toContain("&lt;details&gt;");
  });

  it("sanitizes dangerous HTML in authored previews", async () => {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const rendered = renderWithQueryClient(
      <ChatMarkdown
        text={
          '<script>alert("xss")</script><a href="javascript:alert(1)" onclick="alert(2)">safe label</a><img src="data:text/html,evil" onerror="alert(3)"><iframe src="https://example.com"></iframe><form><input name="location"></form>'
        }
        cwd={undefined}
        isStreaming={false}
        parseHtml
      />,
    );
    expect(rendered).not.toContain("<script");
    expect(rendered).not.toContain('alert("xss")');
    expect(rendered).not.toContain("javascript:");
    expect(rendered).toContain("safe label");
    expect(rendered).not.toContain("onclick");
    expect(rendered).not.toContain("onerror");
    expect(rendered).not.toContain("data:text/html");
    expect(rendered).not.toContain("<iframe");
    expect(rendered).not.toContain("<form");
    expect(rendered).not.toContain('name="location"');
  });

  it("preserves Markdown features in authored HTML previews", async () => {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const text = [
      "Euler $x^2$.",
      "$$\n x^2 \n$$",
      "> [!NOTE]\n> Searchable alert",
      "[local notes](file:///tmp/notes.md)",
      "[thread link](thread://thread-abc) and [Synara link](synara://thread/thread-def)",
      "- [ ] Task",
    ].join("\n\n");
    const rendered = renderWithQueryClient(
      <ChatMarkdown
        text={text}
        cwd="/tmp"
        parseHtml
        findQuery="Searchable"
        onOpenThread={() => {}}
      />,
    );
    expect(rendered).toContain('class="katex"');
    expect(rendered).toContain("katex-display");
    expect(rendered).toContain('data-github-alert="note"');
    expect(rendered).toContain('data-chat-find-match="true"');
    expect(rendered).toContain("/tmp/notes.md");
    expect(rendered).toContain('title="/tmp/notes.md"');
    expect(rendered).toContain('href="/tmp/notes.md"');
    expect(rendered).toContain('type="checkbox"');
    expect(rendered).not.toContain("thread://");
    expect(rendered).not.toContain("synara://");
    expect(rendered).toContain("<button");
  });

  it("leaves blockquotes with inline text after the marker as plain quotes", async () => {
    const markup = await renderMarkdown("> [!NOTE] not an alert");

    expect(markup).not.toContain("data-github-alert");
    expect(markup).toContain("[!NOTE] not an alert");
  });

  it("renders synara://thread links as thread buttons, accepting encoded titles", async () => {
    const markup = await renderMarkdownWithThreadOpener(
      "Finished [Mars public opinion research](synara://thread/Mars%20public%20opinion%20research) and [raw id](synara://thread/thread-abc-123).",
    );

    // Both links take the thread-button branch instead of rendering as raw
    // anchors or unparseable text.
    expect(markup).toContain("<button");
    expect(markup).toContain("Mars public opinion research");
    expect(markup).toContain("raw id");
    expect(markup).not.toContain("synara://thread/");
  });

  it("renders thread:// links as thread buttons", async () => {
    const markup = await renderMarkdownWithThreadOpener(
      "Finished [Mars research](thread://thread-abc-123).",
    );

    expect(markup).toContain("<button");
    expect(markup).toContain("Mars research");
    expect(markup).not.toContain("thread://thread-abc-123");
  });

  it("keeps links and code intact when math is present", async () => {
    const markup = await renderMarkdown(
      [
        "Read [local notes](./notes.md) and [external docs](https://example.com).",
        "",
        "Inline math $x^2 + y^2$ still renders.",
        "",
        "Inline code `$z$` stays literal.",
        "",
        "```ts",
        'const price = "$5";',
        "```",
      ].join("\n"),
    );

    expect(markup).toContain('href="./notes.md"');
    expect(markup).not.toContain('href="./notes.md" target="_blank"');
    expect(markup).toContain(
      'href="https://example.com" target="_blank" rel="noopener noreferrer"',
    );
    expect(markup).toContain("<code>$z$</code>");
    expect(markup).toContain("const price = &quot;$5&quot;;");
    expect(markup.match(/class="katex"/g) ?? []).toHaveLength(1);
  });

  it("keeps KaTeX trust-gated commands inert", async () => {
    const markup = await renderMarkdown(
      String.raw`Math $\href{javascript:alert(1)}{x}$ and $\htmlClass{evil}{y}$.`,
    );

    expect(markup).not.toContain('href="javascript:');
    expect(markup).not.toContain('class="evil"');
    expect(markup).not.toContain("<a ");
  });

  it("keeps bracketed display formulas intact without swallowing subsequent prose and tables", async () => {
    const markup = await renderMarkdown(String.raw`- **Decay gate**:

$$
\alpha_t
=
\exp\left[-\exp(A)\operatorname{softplus}(W_\alpha x_t+b_\alpha)\right],
$$

正常正文 **仍然加粗**。

$$
o_t
=
W_o\left[\sigma(W_zx_t)\odot\operatorname{RMSNorm}(y_t)\right].
$$

| Operation | FLOPs |
|---|---:|
| Read | $d_kd_v$ |

[route](/src/_chat.$threadId.tsx)`);

    expect(markup.match(/class="katex-display"/g) ?? []).toHaveLength(2);
    expect(markup).not.toContain("katex-error");
    expect(markup).not.toMatch(/<h[12][ >]/);
    expect(markup).toContain("<strong>仍然加粗</strong>");
    expect(markup).toContain("<table>");
    expect(markup).toContain('href="/src/_chat.$threadId.tsx"');
  });

  it("preserves brackets inside inline math and ordinary prose beside links", async () => {
    const markup = await renderMarkdown(
      String.raw`[note] $x[0]+y[1]$ and $\left[f(x)\right]$; [route](/src/$id.tsx). Price $5.`,
    );

    expect(markup.match(/class="katex"/g) ?? []).toHaveLength(2);
    expect(markup).not.toContain("katex-error");
    expect(markup).toContain("[note]");
    expect(markup).toContain('href="/src/$id.tsx"');
    expect(markup).toContain("Price $5.");
  });

  it("keeps dollar signs in markdown file links from becoming math", async () => {
    const source =
      "Files touched:\n\n- [_chat.$threadId.tsx](/Users/julius/project/apps/web/src/routes/_chat.$threadId.tsx:1192)";
    const markup = await renderMarkdown(source, "/Users/julius/project");

    expect(markup).toContain(
      'href="/Users/julius/project/apps/web/src/routes/_chat.$threadId.tsx:1192"',
    );
    expect(markup).toContain("_chat.$threadId.tsx");
    expect(markup).not.toContain('class="katex"');
    expect(markup).not.toContain("CHATMARKDOWNLITERALDOLLARPLACEHOLDER");
  });

  it.each([["Price $5/month; [plan](/pricing/$tier).", "Price $5/month;", "/pricing/$tier"]])(
    "keeps literal dollars before Markdown links: %s",
    async (text, literal, href) => {
      const markup = await renderMarkdown(text);

      expect(markup).toContain(literal);
      expect(markup).toContain(`href="${href}"`);
      expect(markup).not.toContain('class="katex"');
    },
  );

  it("keeps literal dollars before Markdown images without consuming their URLs", async () => {
    const markup = await renderMarkdown(
      "Use $ASSET for ![preview](https://example.com/assets/$variant.png).",
    );

    expect(markup).toContain("Use $ASSET for");
    expect(markup).toContain('src="https://example.com/assets/$variant.png"');
    expect(markup).not.toContain('class="katex"');
  });

  it("puts images that share a paragraph with prose on their own row", async () => {
    const markup = await renderMarkdown(
      "Retry:\n![a](https://example.com/a.png)\n![b](https://example.com/b.png)  \nAfter.\n\n" +
        "![solo](https://example.com/solo.png) ![pair](https://example.com/pair.png)",
    );

    expect(markup).toContain(
      '<p>Retry:\n<span class="chat-markdown-image-row"><img src="https://example.com/a.png" alt="a" loading="lazy"/>\n<img src="https://example.com/b.png" alt="b" loading="lazy"/></span>After.</p>',
    );
    // Image-only paragraphs already stand alone and keep their inline flow.
    expect(markup).toContain(
      '<p><img src="https://example.com/solo.png" alt="solo" loading="lazy"/> <img src="https://example.com/pair.png" alt="pair" loading="lazy"/></p>',
    );
  });

  it("keeps the image row class in sanitized authored previews", async () => {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const rendered = renderWithQueryClient(
      <ChatMarkdown
        text={'Shot: ![a](https://example.com/a.png)\n\n<span class="evil">x</span>'}
        cwd={undefined}
        isStreaming={false}
        parseHtml
      />,
    );

    expect(rendered).toContain('<span class="chat-markdown-image-row"><img');
    expect(rendered).not.toContain('class="evil"');
  });

  it("preserves bracketed TeX that also resembles a dollar-free Markdown link", async () => {
    const markup = await renderMarkdown("Math $[f](x)$ and $2[f](x)$.");

    expect(markup.match(/class="katex"/g) ?? []).toHaveLength(2);
    expect(markup).not.toContain("katex-error");
    expect(markup).not.toContain('href="x"');
  });

  it.each([
    ["$x[0]+y[", "$x[0]+y[1]$"],
    ["$$\n\\left[x[0]", "$$\n\\left[x[0]\\right]\n$$"],
  ])(
    "renders partial and completed bracketed formulas beside links: %s",
    async (partial, complete) => {
      const prefix = "Use $PATH and [route](/src/$id.tsx).\n\n";
      const partialMarkup = await renderMarkdown(prefix + partial);
      const completeMarkup = await renderMarkdown(prefix + complete + "\n\n**Still prose.**");

      expect(partialMarkup).not.toContain('class="katex"');
      expect(completeMarkup.match(/class="katex"/g) ?? []).toHaveLength(1);
      expect(completeMarkup).toContain("<strong>Still prose.</strong>");
      for (const markup of [partialMarkup, completeMarkup]) {
        expect(markup).toContain("Use $PATH and");
        expect(markup).toContain('href="/src/$id.tsx"');
        expect(markup).not.toContain("katex-error");
      }
    },
  );

  it.each([
    [
      "It costs $5 to $10 per seat. Escape \\$E=mc^2\\$ when you want literal TeX.",
      ["$5 to $10", "$E=mc^2$"],
    ],
    ["Use $USD$ for price and $PATH$ for shell lookup.", ["$USD$", "$PATH$"]],
  ])(
    "keeps ordinary and all-caps dollar text literal instead of math: %s",
    async (text, literals) => {
      const markup = await renderMarkdown(text);

      for (const literal of literals) expect(markup).toContain(literal);
      expect(markup).not.toContain('class="katex"');
    },
  );

  it("renders numeric coefficients in every table row", async () => {
    const markup = await renderMarkdown(String.raw`| Operation | FLOPs |
|---|---:|
| Decay | $d_kd_v$ |
| Read | $2d_kd_v$ |
| Write | $2d_kd_v$ |
| Output | $2d_kd_v$ |`);
    expect(markup.match(/class="katex"/g) ?? []).toHaveLength(4);
    expect(markup).not.toContain("katex-error");
    expect(markup).not.toContain("$2d_kd_v$");
  });

  it("renders numeric expressions while keeping prices and code literal", async () => {
    const markup = await renderMarkdown(
      String.raw`Prices $5, $5 to $10, $5-$10 and $29.470. Math $2x$, $2.5x$, $2 + 3 = 5$, $2^{10}$ and $2\pi$.` +
        " Code `$2d_kd_v$`.",
    );
    expect(markup.match(/class="katex"/g) ?? []).toHaveLength(5);
    expect(markup).not.toContain("katex-error");
    expect(markup).toContain("$5 to $10");
    expect(markup).toContain("$5-$10");
    expect(markup).toContain("$29.470");
    expect(markup).toContain("<code>$2d_kd_v$</code>");
  });

  it("renders a table whose delimiter row is missing cells", async () => {
    // Models regularly emit a delimiter row with fewer cells than the header;
    // GFM rejects the whole block on the mismatch and the table degrades into
    // one run-on paragraph of pipes. The repair pass pads the delimiter row.
    const markup = await renderMarkdown(
      [
        "Studio vs. normal mode:",
        "",
        "| | Normal mode | Studio |",
        "|---|---|",
        "| Purpose | Focused, interactive work | Long-running, agent-led work |",
      ].join("\n"),
    );

    expect(markup).toContain("<table>");
    expect(markup).toContain('<th data-table-column="text">Studio</th>');
    expect(markup).toContain('<td data-table-column="short">Purpose</td>');
    expect(markup).not.toContain("|---|");
  });

  it("marks table columns by content and offers a copy button", async () => {
    const markup = await renderMarkdown(
      [
        "| | Peak memory | Time | Cost |",
        "|---|---|---|---|",
        "| Reading the transcript for the prediction (largest seeded thread) | 290 MB | 3.1–4.9 s | $12.50 |",
        "| Opening a chat | – | 0.7 s | $123,456.789–$234,567.890 |",
      ].join("\n"),
    );

    expect(markup).toContain('aria-label="Copy table"');
    expect(markup).toContain('<th data-table-column="numeric">Time</th>');
    expect(markup).toContain('<td data-table-column="numeric">3.1–4.9\u00A0s</td>');
    expect(markup).toContain('<td data-table-cell="empty" data-table-column="numeric">–</td>');
    expect(markup).toContain('<td data-table-column="numeric">$12.50</td>');
    expect(markup).toContain('<td data-table-column="numeric">$123,456.789–$234,567.890</td>');
    expect(markup).toMatch(/<td data-table-column="text">Reading the transcript/);
  });

  it("keeps pipe-and-dash lines inside code fences out of table repair", async () => {
    const markup = await renderMarkdown(["```", "| a | b |", "|---|", "```"].join("\n"));

    expect(markup).not.toContain("<table>");
    expect(markup).toContain("|---|");
  });

  it("wraps in-thread find matches and records source offsets", async () => {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const markup = renderToStaticMarkup(
      <ChatMarkdown
        text="Error in src/app.ts and another error here."
        cwd={undefined}
        isStreaming={false}
        findQuery="error"
        findActiveRange={{ startOffset: 32, endOffset: 37 }}
      />,
    );
    expect(markup).toContain('data-chat-find-match="true"');
    expect(markup).toContain('data-chat-find-match="active"');
    expect(markup).toContain("chat-find-match-active");
    expect(markup).toContain('data-chat-find-start="0"');
    expect(markup).toContain('data-chat-find-start="32"');
  });

  it("keeps fenced-code find matches after the highlighter replaces children", async () => {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const markup = renderToStaticMarkup(
      <ChatMarkdown
        text={["```", "Error: command failed", "```"].join("\n")}
        cwd={undefined}
        isStreaming={false}
        findQuery="error"
      />,
    );
    expect(markup).toContain("chat-find-match");
    expect(markup).toContain("Error");
  });

  it("keeps active find offsets aligned inside inline file chips", async () => {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const text = "See `/tmp/error.ts` for details.";
    const startOffset = text.indexOf("error");
    const markup = renderToStaticMarkup(
      <ChatMarkdown
        text={text}
        cwd={undefined}
        isStreaming={false}
        findQuery="error"
        findActiveRange={{ startOffset, endOffset: startOffset + "error".length }}
      />,
    );

    expect(markup).toContain('data-chat-find-match="active"');
    expect(markup).toContain(`data-chat-find-start="${String(startOffset)}"`);
    expect(markup).toContain(">error</span>");
  });

  it.each([
    ["scripts/delete_uploadthing.py", "scripts/delete_uploadthing.py"],
    ["SKILL.md:1", "SKILL.md"],
  ])("joins relative chip %s onto a directory declared in the same message", async (chip, file) => {
    const markup = await renderMarkdown(
      ["**Dir:** `/Users/tester/.agents/skills/annotate-pr`", "", `- \`${chip}\``].join("\n"),
      "/Users/tester/Documents/Synara/thread",
    );

    expect(markup).toContain(`title="/Users/tester/.agents/skills/annotate-pr/${file}"`);
    expect(markup).not.toContain(`href="/Users/tester/Documents/Synara/thread/${file}"`);
  });
});

describe("ChatMarkdown user variant", () => {
  it("keeps single newlines as hard breaks", async () => {
    const markup = await renderUserMarkdown("first line\nsecond line");

    expect(markup).toContain("first line<br/>\nsecond line");
  });

  it("keeps dollars literal instead of parsing math", async () => {
    const markup = await renderUserMarkdown("It costs $5 and $x^2$ stays literal.");

    expect(markup).toContain("$5");
    expect(markup).toContain("$x^2$");
    expect(markup).not.toContain('class="katex"');
  });

  it("renders composer skill tokens as chips", async () => {
    const markup = await renderUserMarkdown("run $deep-research on this");

    expect(markup).toContain("Deep Research");
    expect(markup).not.toContain("$deep-research");
  });

  it("keeps composer tokens literal inside inline code", async () => {
    const markup = await renderUserMarkdown("literal `$deep-research` here");

    expect(markup).toContain("<code>$deep-research</code>");
    expect(markup).not.toContain("Deep Research");
  });

  it("keeps Object.prototype member names as literal inline code", async () => {
    // `inlineCodeFilePath` strips wrapping quotes, so the quoted forms reach the icon
    // tables as the bare keys `constructor` / `__proto__`.
    for (const token of ["constructor", "__proto__", '"constructor"', '"__proto__"']) {
      const markup = await renderUserMarkdown(`what if a key is \`${token}\``);

      expect(markup).toContain("<code>");
      expect(markup).not.toContain('data-slot="central-icon"');
    }
  });

  it("renders @-mention tokens as mention chips", async () => {
    const markup = await renderUserMarkdown("check @src/utils/model.ts please");

    expect(markup).toContain('title="src/utils/model.ts"');
    expect(markup).not.toContain("@src/utils/model.ts");
  });

  it("renders pasted URLs as interactive link chips", async () => {
    const markup = await renderUserMarkdown("see https://example.com/docs now");

    expect(markup).toContain('title="https://example.com/docs"');
    expect(markup).toContain("<button");
  });
});

it("opens Obsidian aliases relative to the vault and leaves code unchanged", async () => {
  const { default: ChatMarkdown } = await import("./ChatMarkdown");
  const markup = renderWithQueryClient(
    <ChatMarkdown
      text={
        "Read [[03-Resources/papers/Qwen-3.8-Flash-Next.pdf|论文]] and [[My note]]. Code `[[literal|text]]`."
      }
      cwd="/vault/02-Areas/Career"
      wikiLinkRoot="/vault"
    />,
  );
  expect(markup).toContain('href="/vault/03-Resources/papers/Qwen-3.8-Flash-Next.pdf"');
  expect(markup).toContain("论文");
  expect(markup).toContain('href="/vault/My%20note.md"');
  expect(markup).toContain("<code>[[literal|text]]</code>");
  expect(markup).not.toContain("[[03-Resources");
});

it("shares a settled parse only between opted-in renders with the same parse inputs", async () => {
  const { default: ChatMarkdown } = await import("./ChatMarkdown");
  const text = "Shared parse: see [[My note]] and **bold**.";
  const render = (props: { wikiLinkRoot: string; variant?: "user" }) =>
    renderWithQueryClient(<ChatMarkdown text={text} cwd="/vault/notes" shareParse {...props} />);
  const first = render({ wikiLinkRoot: "/vault" });
  const again = render({ wikiLinkRoot: "/vault" });
  const otherRoot = render({ wikiLinkRoot: "/other" });
  const user = render({ wikiLinkRoot: "/vault", variant: "user" });

  expect(again).toBe(first);
  expect(first).toContain('href="/vault/My%20note.md"');
  expect(otherRoot).toContain('href="/other/My%20note.md"');
  expect(otherRoot).not.toContain("/vault/");
  // User messages parse with their own plugins (no wiki links), never the shared tree.
  expect(user).not.toContain('href="/vault/My%20note.md"');
});

it("keeps previews, huge messages and streaming text out of the shared parse cache", async () => {
  const { default: ChatMarkdown, getSharedParseCacheSizeForTests } = await import("./ChatMarkdown");
  const before = getSharedParseCacheSizeForTests();
  // Not opted in: file previews, PR bodies and dialogs change or can be huge.
  renderWithQueryClient(<ChatMarkdown text={"# Preview\n\nbody v1"} cwd="/repo" parseHtml />);
  renderWithQueryClient(<ChatMarkdown text={"# Preview\n\nbody v2"} cwd="/repo" />);
  // Opted in, but one entry may not outweigh the rest of the cache.
  renderWithQueryClient(
    <ChatMarkdown text={`huge ${"word ".repeat(40_000)}`} cwd="/repo" shareParse />,
  );
  renderWithQueryClient(<ChatMarkdown text="streaming reply" cwd="/repo" shareParse isStreaming />);
  expect(getSharedParseCacheSizeForTests()).toBe(before);

  renderWithQueryClient(<ChatMarkdown text="settled transcript reply" cwd="/repo" shareParse />);
  expect(getSharedParseCacheSizeForTests()).toBe(before + 1);
});

it.each(["\n", "\r\n"])(
  "keeps wiki links on the first line of a GitHub alert (%j)",
  async (eol) => {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const markup = renderWithQueryClient(
      <ChatMarkdown
        text={`> [!NOTE]${eol}> See [[My note]] now`}
        cwd="/vault"
        wikiLinkRoot="/vault"
      />,
    );
    expect(markup).toContain('data-github-alert="note"');
    expect(markup).toContain('href="/vault/My%20note.md"');
    expect(markup).not.toContain("[[My note]]");
  },
);

describe("workspace Wiki links", () => {
  it.each([
    ["/vault/root #1", "/vault/root%20%231/My%20%2520%20note.md", "/vault/root #1/My %20 note.md"],
    [
      "C:\\Users\\me\\vault",
      "C:/Users/me/vault/My%20%2520%20note.md",
      "C:/Users/me/vault/My %20 note.md",
    ],
    [
      "\\\\server\\share\\vault",
      "//server/share/vault/My%20%2520%20note.md",
      "//server/share/vault/My %20 note.md",
    ],
  ])("opens encoded file paths under %s", async (root, href, target) => {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const markup = renderWithQueryClient(
      <ChatMarkdown text="[[My %20 note|Read note]]" cwd={root} wikiLinkRoot={root} />,
    );
    expect(markup).toContain(`href="${href}"`);
    expect(markup).toContain(`title="${target}"`);
    expect(markup).not.toContain('target="_blank"');
  });

  it.each([
    "Before [[note|Alias]] after",
    "Escaped \\* and &amp; Before [[note]] after",
    "First line\r\nBefore [[note]] after",
    "> First line\r\n> [[note]] after",
    "> [!TIP]\r\n>   Before [[note]] after",
    "- First line\n  [[note]] after",
    "[[note]] &amp; \\* after",
    "[[note|Label &amp; after]]",
    "Cost \\$5 [[note]] after",
  ])("keeps find source offsets in %s", async (text) => {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const startOffset = text.indexOf("after");
    const markup = renderWithQueryClient(
      <ChatMarkdown
        text={text}
        cwd="/vault"
        findQuery="after"
        findActiveRange={{ startOffset, endOffset: startOffset + 5 }}
      />,
    );
    expect(markup).toContain(`data-chat-find-start="${startOffset}"`);
    expect(markup).toContain('data-chat-find-match="active"');
  });

  it("leaves escaped syntax, embeds, and unsupported headings literal", async () => {
    const markup = await renderMarkdown(
      "\\[\\[escaped]] ![[embed]] [[note#Heading]] [[#Heading]] `[[code]]`",
      "/vault",
    );
    expect(markup).toContain("[[escaped]]");
    expect(markup).toContain("![[embed]]");
    expect(markup).toContain("[[note#Heading]]");
    expect(markup).not.toContain("href=");
  });
});

it.each(["> First line\n> [[note|Read note]] after", "- First line\n  [[note|Read note]] after"])(
  "opens Wiki links on Markdown continuation lines: %s",
  async (text) => {
    const markup = await renderMarkdown(text, "/vault");
    expect(markup).toContain('href="/vault/note.md"');
    expect(markup).toContain("Read note");
  },
);

it("keeps dollar filenames separate from math and rejects escaped delimiters", async () => {
  const text = String.raw`Use $PATH: [[notes/$threadId.tsx|Route]]. Formula $2x[0]$; \[\[literal\]\]. [[foo\]] [[note\|alias]]`;
  const markup = await renderMarkdown(text, "/vault");
  expect(markup).toContain('href="/vault/notes/$threadId.tsx"');
  expect(markup.match(/class="katex"/g)).toHaveLength(1);
  expect(markup).toContain("[[literal]]");
  expect(markup).not.toContain("foo.md");
  expect(markup).not.toContain("alias.md");
  expect(markup.match(/href=/g)).toHaveLength(1);
});

describe("ChatMarkdown streaming block split", () => {
  // Each sample renders block by block while streaming (split path) and as a
  // single parse once complete; both must produce identical markup.
  const PARITY_CORPUS: Readonly<Record<string, string>> = {
    prose: [
      "# Plan",
      "",
      "Read `/tmp/project/src/app.ts` and [docs](https://example.com) first.",
      "",
      "## Steps",
      "",
      "Costs $5 and $10, with $x^2$ inline math.",
      "",
      "---",
      "",
      "Closing [[notes/todo]] link.",
    ].join("\n"),
    fences: [
      "Intro.",
      "",
      "```ts",
      "const a = 1;",
      "",
      "# not a heading",
      "```",
      "After the fence.",
      "",
      "~~~",
      "raw",
      "~~~",
      "",
      "## Done",
    ].join("\n"),
    lists: [
      "- one",
      "- two",
      "",
      "  continued",
      "",
      "1. Step",
      "",
      "   ```bash",
      "   npm i",
      "",
      "   npm test",
      "   ```",
      "",
      "2. Next",
      "",
      "## Tasks",
      "",
      "- [ ] open task",
      "- [x] done task",
      "",
      "## End",
    ].join("\n"),
    tables: [
      "## Table",
      "",
      "| a | b | c |",
      "|---|---|",
      "| 1 | 2 | 3 |",
      "",
      "## Next",
      "",
      "Text.",
    ].join("\n"),
    quotes: [
      "> [!WARNING]",
      "> Careful here.",
      "",
      "# Heading",
      "",
      "> quote",
      ">",
      "> # quoted heading",
      "",
      "***",
      "",
      "End.",
    ].join("\n"),
    math: ["Before.", "", "$$", "a = b", "", "c = d", "$$", "", "## After", "", "$$x$$"].join("\n"),
    html: ["<details>", "", "## Inside", "", "</details>", "", "## After", ""].join("\n"),
    htmlComment: ["## Before", "", "<!--", "", "# hidden", "", "-->", "", "## After"].join("\n"),
    references:
      "See [the docs][docs].\n\n## Section\n\nMore[^1].\n\n[docs]: https://example.com\n\n[^1]: A note.",
  };

  async function renderStreamingAndComplete(
    text: string,
    props: Partial<React.ComponentProps<typeof import("./ChatMarkdown").default>> = {},
  ) {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const render = (isStreaming: boolean) =>
      renderWithQueryClient(
        <ChatMarkdown text={text} cwd="/tmp/project" isStreaming={isStreaming} {...props} />,
      );
    return { streaming: render(true), complete: render(false) };
  }

  it.each(Object.entries(PARITY_CORPUS))(
    "renders %s identically while streaming and when complete",
    async (_name, text) => {
      const { streaming, complete } = await renderStreamingAndComplete(text);
      expect(streaming).toBe(complete);
      // A find query exposes every text node's source offset in the markup.
      const found = await renderStreamingAndComplete(text, { findQuery: "e" });
      expect(found.streaming).toBe(found.complete);
      expect(found.streaming).toContain("data-chat-find-start");
    },
  );

  it("splits the streaming samples into several blocks", async () => {
    const { splitStreamingMarkdownBlocks } = await import("./chat/streamingMarkdownBlocks");
    for (const [name, text] of Object.entries(PARITY_CORPUS)) {
      const blockCount = splitStreamingMarkdownBlocks(text).blocks.length;
      // Definitions and comment blocks spanning blank lines are never split.
      if (name === "references" || name === "htmlComment") expect(blockCount, name).toBe(1);
      else expect(blockCount, name).toBeGreaterThan(1);
    }
  });

  it("keeps find offsets and bidi blocks aligned in later blocks", async () => {
    const text = PARITY_CORPUS.fences! + "\n\nAn error appears here, and `/tmp/error.ts` too.";
    const startOffset = text.lastIndexOf("error");
    const { streaming, complete } = await renderStreamingAndComplete(text, {
      findQuery: "error",
      findActiveRange: { startOffset, endOffset: startOffset + "error".length },
      directionMode: "auto-blocks",
    });
    expect(streaming).toBe(complete);
    expect(streaming).toContain(`data-chat-find-start="${String(startOffset)}"`);
    expect(streaming).toContain('data-chat-find-match="active"');
    expect(streaming).toContain('<h2 dir="ltr">');
  });
});

describe("defaultWrapCode", () => {
  it("defaults fenced code blocks to unwrapped and wraps when defaultWrapCode is true", async () => {
    const { default: ChatMarkdown } = await import("./ChatMarkdown");
    const sample = "```ts\nconst longUrl = 'https://example.com/' + 'a'.repeat(120);\n```";

    const unwrapped = renderWithQueryClient(
      <ChatMarkdown text={sample} cwd={undefined} isStreaming={false} />,
    );
    expect(unwrapped).toContain('data-wrap="false"');

    const wrapped = renderWithQueryClient(
      <ChatMarkdown text={sample} cwd={undefined} isStreaming={false} defaultWrapCode />,
    );
    expect(wrapped).toContain('data-wrap="true"');
  });
});
