import "../../index.css";

import { type InlineVisualSpec, type NativeApi, ThreadId } from "@synara/contracts";
import { act, type CSSProperties } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { userEvent } from "vitest/browser";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { InlineVisualBlocks } from "./InlineVisualBlocks";

const THREAD_ID = ThreadId.makeUnsafe("thread-visual-blocks");
let visualCount = 0;

let cleanup: (() => Promise<void>) | null = null;
async function unmountBlocks() {
  await cleanup?.();
  cleanup = null;
}

afterEach(async () => {
  await unmountBlocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mountBlocks(
  source: InlineVisualSpec | string,
  onSendChoice = vi.fn(),
  failure?: unknown,
  width = 640,
) {
  // A fresh id per mount: reader state is kept per visual across remounts.
  visualCount += 1;
  const visualId = `vis_${String(visualCount).padStart(32, "0")}`;
  vi.stubGlobal("nativeApi", {
    orchestration: {
      getInlineVisual: vi.fn(async () => {
        if (failure !== undefined) throw failure;
        return {
          visualId,
          html: typeof source === "string" ? source : JSON.stringify(source),
        };
      }),
    },
  } as unknown as NativeApi);
  const client = new QueryClient();
  const screen = await render(
    <QueryClientProvider client={client}>
      {/* The chat size from Settings, which the app sets on the root. */}
      <div style={{ width, "--app-font-size-chat": "14px" } as CSSProperties}>
        <InlineVisualBlocks
          threadId={THREAD_ID}
          visual={{
            visualId,
            format: "components",
            title: "Test visual",
            height: 200,
            byteLength: 10,
            sha256: "a".repeat(64),
          }}
          actions={{ cwd: undefined, onSendChoice }}
        />
      </div>
    </QueryClientProvider>,
  );
  cleanup = async () => {
    await screen.unmount();
    client.clear();
  };
  return { screen, onSendChoice };
}

it("recomputes calculator outputs as the reader edits an input", async () => {
  const { screen } = await mountBlocks({
    blocks: [
      {
        type: "calculator",
        inputs: [
          { id: "total", label: "Bill", value: 90 },
          { id: "people", label: "People", value: 3 },
        ],
        outputs: [
          { id: "each", label: "Each", formula: "total / people", prefix: "$", decimals: 2 },
          { label: "Each with tip", formula: "each * 1.1", prefix: "$", decimals: 2 },
        ],
      },
    ],
  });
  await expect.element(screen.getByText("$30.00")).toBeVisible();
  await expect.element(screen.getByText("$33.00")).toBeVisible();

  const people = screen.getByLabelText("People");
  await userEvent.clear(people);
  await userEvent.type(people, "4");

  await expect.element(screen.getByText("$22.50")).toBeVisible();
  await expect.element(screen.getByText("$24.75")).toBeVisible();
});

const change = (label: string) =>
  [...document.querySelectorAll('[role="listitem"]')]
    .find((item) => item.textContent?.startsWith(label))
    ?.textContent?.replace(/\s+/g, " ");

it("draws a before/after bar as one item with its change", async () => {
  const { screen } = await mountBlocks({
    blocks: [
      {
        type: "bar-chart",
        unit: "ms",
        baselineLabel: "Prima",
        valueLabel: "Dopo",
        better: "lower",
        items: [
          { label: "Cold open", value: 279, baseline: 329 },
          { label: "Scripting", value: 674, baseline: 459 },
        ],
      },
    ],
  });
  await expect.element(screen.getByText("Prima")).toBeVisible();
  expect(change("Cold open")).toContain("329 → 279 ms");
  expect(change("Cold open")).toContain("-15%");
  expect(change("Scripting")).toContain("+47%");
  // One row per item: its single bar sits level with its label.
  const row = screen.getByRole("listitem").elements()[0]!;
  const label = screen.getByText("Cold open").element().getBoundingClientRect();
  const bar = row.lastElementChild!.getBoundingClientRect();
  expect(bar.top + bar.height / 2).toBeGreaterThan(label.top);
  expect(bar.top + bar.height / 2).toBeLessThan(label.bottom);
});

it("sends one follow-up choice and then holds the others", async () => {
  const { screen, onSendChoice } = await mountBlocks({
    blocks: [
      {
        type: "choices",
        options: [
          { label: "Fix it now", message: "Please fix the regression now." },
          { label: "Explain more" },
        ],
      },
    ],
  });

  await screen.getByRole("button", { name: /Fix it now/ }).click();

  expect(onSendChoice).toHaveBeenCalledExactlyOnceWith("Please fix the regression now.");
  await expect.element(screen.getByRole("button", { name: /Explain more/ })).toBeDisabled();
});

const firstColumn = () =>
  [...document.querySelectorAll("tbody tr td:first-child")].map((cell) => cell.textContent);

it("switches tabs and sorts a table by a numeric column", async () => {
  const { screen } = await mountBlocks({
    blocks: [
      {
        type: "tabs",
        tabs: [
          {
            label: "Sizes",
            blocks: [
              {
                type: "table",
                columns: [{ label: "Package" }, { label: "KB", format: "number" }],
                rows: [
                  ["shared", 402],
                  ["web", 1840],
                  ["server", 1120],
                ],
              },
            ],
          },
          { label: "Notes", blocks: [{ type: "markdown", text: "Shiki is the biggest." }] },
        ],
      },
    ],
  });
  await expect.element(screen.getByText("shared")).toBeVisible();
  expect(firstColumn()).toEqual(["shared", "web", "server"]);

  await screen.getByRole("button", { name: "KB" }).click();
  expect(firstColumn()).toEqual(["web", "server", "shared"]);

  await screen.getByRole("radio", { name: "Notes" }).click();
  await expect.element(screen.getByText("Shiki is the biggest.")).toBeVisible();
  expect(document.querySelector("table")).toBeNull();
});

it("says so when the stored spec is not one this client can draw", async () => {
  const { screen } = await mountBlocks(JSON.stringify({ blocks: [{ type: "hologram" }] }));
  await expect.element(screen.getByText("This visual needs a newer Synara.")).toBeVisible();
});

it("consumes a choice synchronously even if two clicks arrive before React renders", async () => {
  const { screen, onSendChoice } = await mountBlocks({
    blocks: [{ type: "choices", options: [{ label: "Continue" }, { label: "Wait" }] }],
  });
  await expect.element(screen.getByRole("button", { name: /Continue/ })).toBeVisible();
  const button = screen.getByRole("button", { name: /Continue/ }).element() as HTMLButtonElement;
  await act(() => {
    button.click();
    button.click();
  });
  expect(onSendChoice).toHaveBeenCalledExactlyOnceWith("Continue");
});

it("does not offer retry for a permanently missing component document", async () => {
  const { screen } = await mountBlocks(
    { blocks: [{ type: "markdown", text: "Unavailable" }] },
    vi.fn(),
    { message: "missing", retryable: false },
  );
  await expect.element(screen.getByText("Visual unavailable.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Retry" }).query()).toBeNull();
});

it("draws losses to the left and gains to the right of the zero axis", async () => {
  const { screen } = await mountBlocks({
    blocks: [
      {
        type: "bar-chart",
        items: [
          { label: "Loss", value: -100 },
          { label: "Gain", value: 100 },
        ],
      },
    ],
  });
  await expect.element(screen.getByText("Loss", { exact: true })).toBeVisible();
  const rows = screen.getByRole("listitem").elements();
  const loss = rows[0]!.querySelector<HTMLElement>('span[style*="width"]')!.getBoundingClientRect();
  const gain = rows[1]!.querySelector<HTMLElement>('span[style*="width"]')!.getBoundingClientRect();
  expect(gain.left).toBeCloseTo(loss.right, 1);
});

it("preserves the visual choices layout on the left-to-right transcript", async () => {
  const { screen } = await mountBlocks({
    blocks: [{ type: "choices", options: [{ label: "أكد الاختيار" }] }],
  });

  const button = screen.getByRole("button", { name: /أكد الاختيار/ });
  await expect.element(button).toBeVisible();
  const row = button.element();
  expect(row.firstElementChild!.getBoundingClientRect().right).toBeLessThan(
    row.getBoundingClientRect().left + row.getBoundingClientRect().width / 2,
  );
});

it("wraps long stat figures instead of cutting them and lines tiles up across a row", async () => {
  const { screen } = await mountBlocks(
    {
      blocks: [
        {
          type: "stats",
          items: [
            { label: "Streaming WAL (#2494)", value: "-66% to -91%", detail: "29.3 MB → 9.9 MB" },
            {
              label: "Projection catch-up across fifty thousand events",
              value: "4.87× faster",
              detail: "25.71 ms → 5.28 ms (50k events) after the projector batches its writes",
            },
          ],
        },
      ],
    },
    vi.fn(),
    undefined,
    340,
  );
  await expect.element(screen.getByText("-66% to -91%")).toBeVisible();
  const figures = ["-66% to -91%", "4.87× faster"].map(
    (text) => screen.getByText(text).element() as HTMLElement,
  );
  for (const figure of figures) {
    expect(figure.scrollWidth).toBeLessThanOrEqual(figure.clientWidth);
    expect(getComputedStyle(figure).textOverflow).not.toBe("ellipsis");
  }
  // Side by side, and the longer label does not push its figure below its neighbor's.
  const [first, second] = figures.map((figure) => figure.getBoundingClientRect());
  expect(second!.left).toBeGreaterThan(first!.right);
  expect(second!.top).toBeCloseTo(first!.top, 0);
  const detail = screen.getByText(/after the projector batches its writes/).element();
  expect(getComputedStyle(detail).webkitLineClamp).toBe("none");
});

it("stacks a wide table into labeled rows when the visual is narrow", async () => {
  const spec: InlineVisualSpec = {
    blocks: [
      {
        type: "table",
        columns: [{ label: "Change" }, { label: "Before" }, { label: "After" }],
        rows: [
          ["#2614 · Desktop close", "270 ms macOS hide fade", "Instant hide"],
          ["#2688 · Working set", "80 ms before", "Lower allocation"],
        ],
      },
    ],
  };
  const narrow = await mountBlocks(spec, vi.fn(), undefined, 340);
  await expect.element(narrow.screen.getByText("Instant hide")).toBeVisible();
  const cell = narrow.screen.getByText("Instant hide").element();
  expect(getComputedStyle(cell, "::before").content).toBe('"After"');
  const sort = narrow.screen.getByRole("button", { name: "Before" });
  await expect.element(sort).toBeVisible();
  await userEvent.click(sort);
  await expect.poll(() => document.querySelector("tbody tr")?.textContent).toContain("#2688");
  await unmountBlocks();

  const wide = await mountBlocks(spec, vi.fn(), undefined, 640);
  await expect.element(wide.screen.getByText("Instant hide")).toBeVisible();
  expect(
    getComputedStyle(wide.screen.getByText("Instant hide").element(), "::before").content,
  ).toBe("none");
  await expect.element(wide.screen.getByRole("button", { name: "Before" })).toBeVisible();
  await unmountBlocks();

  // Short columns still fit side by side, so a narrow visual keeps them a table.
  const short = await mountBlocks(
    {
      blocks: [
        {
          type: "table",
          columns: [{ label: "PR" }, { label: "Area" }, { label: "Status" }],
          rows: [["#2614", "Desktop", "Merged"]],
        },
      ],
    },
    vi.fn(),
    undefined,
    340,
  );
  await expect.element(short.screen.getByText("Merged")).toBeVisible();
  expect(getComputedStyle(short.screen.getByText("Desktop").element(), "::before").content).toBe(
    "none",
  );
});

const PANEL_SPEC: InlineVisualSpec = {
  subtitle: "main vs this branch",
  footnote: "M4 Max, median of 5 runs",
  blocks: [
    {
      type: "stats",
      items: [
        { label: "Cold start", value: "-63%", detail: "1.2 s → 0.4 s", lead: true },
        { label: "Bundle", value: "1.84 MB" },
        { label: "Tests", value: "4,210" },
      ],
    },
    {
      type: "table",
      columns: [{ label: "PR" }, { label: "Status", tones: { Merged: "success" } }],
      rows: [["#2494", "Merged"]],
    },
    { type: "choices", options: [{ label: "Ship it" }] },
  ],
};

it("frames data under the title with its subtitle, lead figure, status pills, and source", async () => {
  const { screen } = await mountBlocks(PANEL_SPEC);
  await expect.element(screen.getByRole("heading", { name: "Test visual" })).toBeVisible();
  await expect.element(screen.getByText("main vs this branch")).toBeVisible();
  await expect.element(screen.getByText("M4 Max, median of 5 runs")).toBeVisible();

  // The lead is set larger than the strip's figures, above them.
  const lead = screen.getByText("-63%").element();
  const figure = screen.getByText("1.84 MB").element();
  expect(parseFloat(getComputedStyle(lead).fontSize)).toBeGreaterThan(
    parseFloat(getComputedStyle(figure).fontSize) * 1.5,
  );
  expect(lead.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    figure.getBoundingClientRect().top,
  );

  // A toned status cell is a tinted pill, not plain text.
  const pill = screen.getByText("Merged").element();
  expect(getComputedStyle(pill).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");

  // Follow-up choices are the reader's next step, outside the panel.
  const panel = screen.getByRole("heading", { name: "Test visual" }).element().closest("section")!;
  expect(panel.contains(screen.getByRole("button", { name: /Ship it/ }).element())).toBe(false);
});

it("copies the visual's data as Markdown", async () => {
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const { screen } = await mountBlocks(PANEL_SPEC);
  await userEvent.click(screen.getByRole("button", { name: "Copy data" }));
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  const copied = writeText.mock.calls[0]![0];
  expect(copied).toContain("### Test visual");
  expect(copied).toContain("- **Cold start:** -63% (1.2 s → 0.4 s)");
  expect(copied).toContain("| #2494 | Merged |");
  expect(copied).not.toContain("Ship it");
});

it("expands the visual into a dialog and closes it", async () => {
  const { screen } = await mountBlocks(PANEL_SPEC);
  await userEvent.click(screen.getByRole("button", { name: "Expand" }));
  const dialog = screen.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByRole("heading", { name: "Test visual" })).toBeVisible();
  await expect.element(dialog.getByText("1.84 MB")).toBeVisible();
  // The dialog is the visual; it offers no second expand or follow-up choices.
  expect(dialog.getByRole("button", { name: "Expand" }).query()).toBeNull();
  expect(dialog.getByRole("button", { name: /Ship it/ }).query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => screen.getByRole("dialog").query()).toBeNull();
});

it("shares edits between the expanded panel and the inline visual", async () => {
  const { screen } = await mountBlocks({
    blocks: [
      {
        type: "calculator",
        inputs: [{ id: "people", label: "People", value: 3 }],
        outputs: [{ label: "Each", formula: "90 / people", prefix: "$", decimals: 2 }],
      },
      { type: "list", style: "checklist", items: [{ title: "Check totals" }] },
    ],
  });
  await expect.element(screen.getByText("$30.00")).toBeVisible();
  const inlinePeople = screen.getByLabelText("People");
  await userEvent.clear(inlinePeople);
  await userEvent.type(inlinePeople, "5");
  await userEvent.click(screen.getByRole("button", { name: "Expand" }));

  const dialog = screen.getByRole("dialog");
  await expect.element(dialog.getByText("$18.00")).toBeVisible();
  const expandedPeople = dialog.getByLabelText("People");
  await userEvent.clear(expandedPeople);
  await userEvent.type(expandedPeople, "4");
  await userEvent.click(dialog.getByRole("checkbox", { name: "Check totals" }));
  await expect.element(dialog.getByText("$22.50")).toBeVisible();

  await userEvent.keyboard("{Escape}");
  await expect.poll(() => dialog.query()).toBeNull();
  await expect.element(screen.getByText("$22.50")).toBeVisible();
  await expect.element(screen.getByRole("checkbox", { name: "Check totals" })).toBeChecked();
});

it("keeps a near-total drop from rounding to -100%", async () => {
  await mountBlocks({
    blocks: [
      {
        type: "bar-chart",
        unit: "ms",
        better: "lower",
        items: [
          { label: "Transpile", value: 0.04, baseline: 21.68 },
          { label: "Hide fade", value: 0, baseline: 270 },
        ],
      },
    ],
  });
  await vi.waitFor(() => expect(change("Transpile")).toContain("-99.8%"));
  expect(change("Hide fade")).toContain("-100%");
});
