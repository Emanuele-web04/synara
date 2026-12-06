import "../../index.css";

import {
  type CodexModelOptions,
  type ModelSlug,
  type ProviderKind,
  ThreadId,
} from "@synara/contracts";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import {
  COMPOSER_DRAFT_STORAGE_KEY,
  useComposerDraftStore,
  useComposerThreadDraft,
  useEffectiveComposerModelState,
} from "../../composerDraftStore";
import { type ProviderModelOption } from "../../providerModelOptions";
import { ComposerModelPicker } from "./ComposerModelPicker";

const THREAD_ID = ThreadId.makeUnsafe("thread-composer-effort-bars");
const GPT_5_5 = "gpt-5.5" as ModelSlug;
const CUSTOM_MODEL = "custom-model" as ModelSlug;

const EMPTY_BY_PROVIDER: Record<ProviderKind, never[]> = {
  claudeAgent: [],
  codex: [],
  cursor: [],
  devin: [],
  antigravity: [],
  grok: [],
  droid: [],
  omp: [],
  opencode: [],
  pi: [],
};

const MODEL_OPTIONS_BY_PROVIDER: Record<ProviderKind, ReadonlyArray<ProviderModelOption>> = {
  ...EMPTY_BY_PROVIDER,
  codex: [
    { slug: GPT_5_5, name: "GPT-5.5" },
    { slug: CUSTOM_MODEL, name: "Custom model" },
  ],
};

function Harness(props: { showEffortBars?: boolean }) {
  const prompt = useComposerThreadDraft(THREAD_ID).prompt;
  const setPrompt = useComposerDraftStore((store) => store.setPrompt);
  const { modelOptions, selectedModel } = useEffectiveComposerModelState({
    threadId: THREAD_ID,
    selectedProvider: "codex",
    threadModelSelection: null,
    projectModelSelection: null,
    customModelsByProvider: EMPTY_BY_PROVIDER,
  });
  return (
    <div>
      {/* Like the composer footer's actions cluster: end-anchored, one gap between controls,
          so a longer effort name grows the trigger toward the start. */}
      <div
        data-testid="composer-scroll-region"
        className="flex w-96 items-center justify-end gap-2"
      >
        <ComposerModelPicker
          provider="codex"
          model={(selectedModel ?? GPT_5_5) as ModelSlug}
          lockedProvider={null}
          modelOptionsByProvider={MODEL_OPTIONS_BY_PROVIDER}
          onProviderModelChange={vi.fn()}
          threadId={THREAD_ID}
          modelOptions={modelOptions?.codex}
          prompt={prompt}
          onPromptChange={(next) => setPrompt(THREAD_ID, next)}
          {...(props.showEffortBars === undefined ? {} : { showEffortBars: props.showEffortBars })}
        />
        <button type="button" aria-label="Next control" className="size-7 rounded-full" />
      </div>
    </div>
  );
}

async function mountBars(
  model: ModelSlug,
  options?: CodexModelOptions,
  harnessProps: { showEffortBars?: boolean } = {},
) {
  useComposerDraftStore.getState().setModelSelection(THREAD_ID, {
    provider: "codex",
    model,
    ...(options ? { options } : {}),
  });
  return render(<Harness {...harnessProps} />);
}

function effortSlider() {
  return page.getByRole("slider", { name: "Reasoning effort" });
}

function modelTrigger() {
  return page.getByRole("button", { name: "Change model and reasoning" });
}

function bars(): HTMLElement[] {
  return Array.from(
    effortSlider().element().querySelectorAll<HTMLElement>("[data-effort-level-index]"),
  );
}

// The ladder popover, top to bottom, with the current level marked "*".
function ladderRows(): string[] | null {
  const ladder = document.querySelector('[data-slot="composer-effort-ladder"]');
  if (!ladder) return null;
  return Array.from(ladder.children, (row) =>
    row.hasAttribute("data-active-level") ? `*${row.textContent}` : (row.textContent ?? ""),
  );
}

function filledBars(): boolean[] {
  return bars().map((bar) => bar.hasAttribute("data-filled"));
}

// The ladder row lit like a hovered menu item, or null when none is.
function highlightedLadderRow(): string | null {
  const row = document.querySelector('[data-slot="composer-effort-ladder"] > [data-highlighted]');
  return row?.textContent ?? null;
}

function storedReasoningEffort(): string | undefined {
  const options = useComposerDraftStore.getState().draftsByThreadId[THREAD_ID]
    ?.modelSelectionByProvider?.codex?.options as CodexModelOptions | undefined;
  return options?.reasoningEffort;
}

// Returns whether the bars cancelled the event, i.e. kept the page from scrolling.
function wheelOver(element: Element, deltaY: number): boolean {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY });
  element.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("ComposerEffortBars", () => {
  beforeEach(() => {
    localStorage.removeItem(COMPOSER_DRAFT_STORAGE_KEY);
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    localStorage.removeItem(COMPOSER_DRAFT_STORAGE_KEY);
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  });

  it("fills the bars up to the current effort and names it for assistive tech", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "high" });
    try {
      const slider = effortSlider();
      await expect.element(slider).toHaveAttribute("aria-valuetext", "High");
      await expect.element(slider).toHaveAttribute("aria-valuenow", "3");
      await expect.element(slider).toHaveAttribute("aria-valuemin", "1");
      await expect.element(slider).toHaveAttribute("aria-valuemax", "4");
      expect(bars().map((bar) => bar.hasAttribute("data-filled"))).toEqual([
        true,
        true,
        true,
        false,
      ]);
      // Every bar is a comfortable click target: the full trigger height, 6px wide.
      for (const bar of bars()) {
        const rect = bar.getBoundingClientRect();
        expect(rect.height).toBeGreaterThanOrEqual(28);
        expect(rect.width).toBeGreaterThanOrEqual(6);
      }
    } finally {
      await screen.unmount();
    }
  });

  it("spaces the effort name, the bars and the next control one cluster gap apart", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "medium" });
    try {
      const label = document.createRange();
      label.selectNodeContents(modelTrigger().getByText("Medium", { exact: true }).element());
      const visibleBars = bars().map((bar) =>
        bar.querySelector(".bg-current")!.getBoundingClientRect(),
      );
      const next = page.getByRole("button", { name: "Next control" }).element();
      // The harness cluster uses gap-2 (8px), like the composer footer.
      expect(visibleBars[0]!.left - label.getBoundingClientRect().right).toBeCloseTo(8, 0);
      expect(next.getBoundingClientRect().left - visibleBars.at(-1)!.right).toBeCloseTo(8, 0);
    } finally {
      await screen.unmount();
    }
  });

  it("keeps the effort name in the trigger and drops the chevron", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "high" });
    try {
      const trigger = modelTrigger();
      await expect.element(trigger.getByText("High", { exact: true })).toBeVisible();
      // The provider icon is the trigger's only icon.
      expect(trigger.element().querySelectorAll("svg")).toHaveLength(1);
      // The bars sit outside the menu button, so clicking them never opens the menu.
      expect(trigger.element().contains(effortSlider().element())).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it("lists the whole ladder in a popover on hover and on keyboard focus", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "medium" });
    try {
      await userEvent.hover(effortSlider());
      await expect.poll(ladderRows).toEqual(["Extra High", "High", "*Medium", "Low"]);
      await userEvent.unhover(effortSlider());
      await expect.poll(ladderRows).toBeNull();

      (modelTrigger().element() as HTMLElement).focus();
      await userEvent.tab();
      await expect.element(effortSlider()).toHaveFocus();
      await expect.poll(ladderRows).toEqual(["Extra High", "High", "*Medium", "Low"]);
    } finally {
      await screen.unmount();
    }
  });

  it("sets the effort to the clicked bar, up and down, without opening the menu", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "medium" });
    try {
      await userEvent.click(bars()[3]!);
      await expect.element(effortSlider()).toHaveAttribute("aria-valuenow", "4");
      expect(storedReasoningEffort()).toBe("xhigh");
      await expect.element(modelTrigger().getByText("Extra High", { exact: true })).toBeVisible();
      await expect.poll(ladderRows).toEqual(["*Extra High", "High", "Medium", "Low"]);

      await userEvent.click(bars()[0]!);
      await expect.element(effortSlider()).toHaveAttribute("aria-valuenow", "1");
      expect(storedReasoningEffort()).toBe("low");
      await expect.element(modelTrigger().getByText("Low", { exact: true })).toBeVisible();
      expect(page.getByRole("searchbox", { name: "Search models" }).elements()).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it("previews the hovered bar's level and restores the committed fill on leave", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "medium" });
    try {
      expect(filledBars()).toEqual([true, true, false, false]);

      await userEvent.hover(bars()[3]!);
      await expect.poll(filledBars).toEqual([true, true, true, true]);
      // The 4th row from the bottom lights up; the check stays on the committed level.
      await expect.poll(ladderRows).toEqual(["Extra High", "High", "*Medium", "Low"]);
      await expect.poll(highlightedLadderRow).toBe("Extra High");
      const highlighted = document.querySelector<HTMLElement>(
        '[data-slot="composer-effort-ladder"] > [data-highlighted]',
      )!;
      expect(getComputedStyle(highlighted).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
      // Visual only: assistive tech and the store keep the committed level.
      await expect.element(effortSlider()).toHaveAttribute("aria-valuenow", "2");
      expect(storedReasoningEffort()).toBe("medium");

      await userEvent.hover(bars()[0]!);
      await expect.poll(filledBars).toEqual([true, false, false, false]);
      await expect.poll(highlightedLadderRow).toBe("Low");

      await userEvent.unhover(effortSlider());
      await expect.poll(filledBars).toEqual([true, true, false, false]);
      expect(effortSlider().element().hasAttribute("data-previewing")).toBe(false);
      expect(storedReasoningEffort()).toBe("medium");
    } finally {
      await screen.unmount();
    }
  });

  it("commits the hovered bar on click, leaving the preview in step with it", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "medium" });
    try {
      await userEvent.hover(bars()[3]!);
      await expect.poll(highlightedLadderRow).toBe("Extra High");
      await userEvent.click(bars()[3]!);
      await expect.element(effortSlider()).toHaveAttribute("aria-valuenow", "4");
      expect(storedReasoningEffort()).toBe("xhigh");
      await expect.poll(ladderRows).toEqual(["*Extra High", "High", "Medium", "Low"]);
      expect(filledBars()).toEqual([true, true, true, true]);
    } finally {
      await screen.unmount();
    }
  });

  it("clears the preview on a wheel step until the pointer reaches another bar", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "medium" });
    try {
      await userEvent.hover(bars()[3]!);
      await expect.poll(filledBars).toEqual([true, true, true, true]);

      expect(wheelOver(bars()[3]!, 100)).toBe(true);
      await expect.element(effortSlider()).toHaveAttribute("aria-valuetext", "Low");
      await expect.poll(filledBars).toEqual([true, false, false, false]);
      await expect.poll(highlightedLadderRow).toBeNull();
      await expect.poll(ladderRows).toEqual(["Extra High", "High", "Medium", "*Low"]);

      await userEvent.hover(bars()[2]!);
      await expect.poll(filledBars).toEqual([true, true, true, false]);
      await expect.poll(highlightedLadderRow).toBe("High");
      expect(storedReasoningEffort()).toBe("low");
    } finally {
      await screen.unmount();
    }
  });

  it("steps effort with the arrow keys and jumps with Home and End", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "medium" });
    try {
      (effortSlider().element() as HTMLElement).focus();
      for (const [key, expected] of [
        ["{ArrowUp}", "High"],
        ["{ArrowRight}", "Extra High"],
        ["{ArrowRight}", "Extra High"],
        ["{ArrowDown}", "High"],
        ["{ArrowLeft}", "Medium"],
        ["{Home}", "Low"],
        ["{End}", "Extra High"],
      ] as const) {
        await userEvent.keyboard(key);
        await expect.element(effortSlider()).toHaveAttribute("aria-valuetext", expected);
      }
      expect(storedReasoningEffort()).toBe("xhigh");
    } finally {
      await screen.unmount();
    }
  });

  it("keeps taking wheel steps at the same pointer position and updates the ladder", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "low" });
    try {
      expect(ladderRows()).toBeNull();
      const bounds = bars()[0]!.getBoundingClientRect();
      const x = bounds.left + bounds.width / 2;
      const y = bounds.top + bounds.height / 2;
      // Hit-test the original point again after each label change.
      for (const [deltaY, expected] of [
        [-100, "Medium"],
        [-100, "High"],
        [-100, "Extra High"],
        [100, "High"],
        [100, "Medium"],
        [100, "Low"],
      ] as const) {
        const target = document.elementFromPoint(x, y);
        expect(target && wheelOver(target, deltaY)).toBe(true);
        await expect.element(effortSlider()).toHaveAttribute("aria-valuetext", expected);
        await expect
          .poll(ladderRows)
          .toEqual(
            ["Extra High", "High", "Medium", "Low"].map((level) =>
              level === expected ? `*${level}` : level,
            ),
          );
      }
    } finally {
      await screen.unmount();
    }
  });

  it("renders no bars when the setting is off", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "high" }, { showEffortBars: false });
    try {
      await expect.element(modelTrigger().getByText("High", { exact: true })).toBeVisible();
      expect(effortSlider().elements()).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it("steps effort up and down with the wheel and clamps at both ends", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "high" });
    try {
      const slider = () => effortSlider().element();

      expect(wheelOver(slider(), -100)).toBe(true);
      await expect.element(effortSlider()).toHaveAttribute("aria-valuetext", "Extra High");
      expect(storedReasoningEffort()).toBe("xhigh");

      // Already at the top: the wheel is still captured, but effort stays put.
      expect(wheelOver(slider(), -100)).toBe(true);
      await expect.element(effortSlider()).toHaveAttribute("aria-valuetext", "Extra High");
      expect(storedReasoningEffort()).toBe("xhigh");

      for (const expected of ["High", "Medium", "Low"]) {
        expect(wheelOver(slider(), 100)).toBe(true);
        await expect.element(effortSlider()).toHaveAttribute("aria-valuetext", expected);
      }
      expect(wheelOver(slider(), 100)).toBe(true);
      await expect.element(effortSlider()).toHaveAttribute("aria-valuetext", "Low");
      expect(storedReasoningEffort()).toBe("low");
    } finally {
      await screen.unmount();
    }
  });

  it("leaves wheel scrolling alone outside the bars", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "high" });
    try {
      await expect.element(effortSlider()).toBeVisible();
      const outside = page.getByTestId("composer-scroll-region").element();
      expect(wheelOver(outside, -100)).toBe(false);
      expect(wheelOver(modelTrigger().element(), -100)).toBe(false);
      expect(storedReasoningEffort()).toBe("high");
    } finally {
      await screen.unmount();
    }
  });

  it("hides the bars for a model without an effort ladder", async () => {
    const screen = await mountBars(CUSTOM_MODEL);
    try {
      await expect.element(modelTrigger()).toBeVisible();
      expect(effortSlider().elements()).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });
});
