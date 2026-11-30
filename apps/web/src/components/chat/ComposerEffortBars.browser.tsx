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

function Harness() {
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
      <div data-testid="composer-scroll-region">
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
        />
      </div>
    </div>
  );
}

async function mountBars(model: ModelSlug, options?: CodexModelOptions) {
  useComposerDraftStore.getState().setModelSelection(THREAD_ID, {
    provider: "codex",
    model,
    ...(options ? { options } : {}),
  });
  return render(<Harness />);
}

function effortMeter() {
  return page.getByRole("meter", { name: "Reasoning effort" });
}

function tooltipText(): string | null {
  return document.querySelector('[data-slot="tooltip-popup"]')?.textContent ?? null;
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
      const meter = effortMeter();
      await expect.element(meter).toHaveAttribute("aria-valuetext", "High");
      await expect.element(meter).toHaveAttribute("aria-valuenow", "3");
      await expect.element(meter).toHaveAttribute("aria-valuemax", "4");
      const bars = meter.element().querySelectorAll("[aria-hidden] > span");
      expect(bars).toHaveLength(4);
      expect(Array.from(bars, (bar) => bar.hasAttribute("data-filled"))).toEqual([
        true,
        true,
        true,
        false,
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it("shows the level name in a tooltip on hover and on keyboard focus", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "medium" });
    try {
      await userEvent.hover(effortMeter());
      await expect.poll(tooltipText).toBe("Medium");
      await userEvent.unhover(effortMeter());
      await expect.poll(tooltipText).toBeNull();

      (
        page.getByRole("button", { name: "Change model and reasoning" }).element() as HTMLElement
      ).focus();
      await userEvent.tab();
      await expect.element(effortMeter()).toHaveFocus();
      await expect.poll(tooltipText).toBe("Medium");
    } finally {
      await screen.unmount();
    }
  });

  it("steps effort up and down with the wheel and clamps at both ends", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "high" });
    try {
      const meter = () => effortMeter().element();

      expect(wheelOver(meter(), -100)).toBe(true);
      await expect.element(effortMeter()).toHaveAttribute("aria-valuetext", "Extra High");
      expect(storedReasoningEffort()).toBe("xhigh");

      // Already at the top: the wheel is still captured, but effort stays put.
      expect(wheelOver(meter(), -100)).toBe(true);
      await expect.element(effortMeter()).toHaveAttribute("aria-valuetext", "Extra High");
      expect(storedReasoningEffort()).toBe("xhigh");

      for (const expected of ["High", "Medium", "Low"]) {
        expect(wheelOver(meter(), 100)).toBe(true);
        await expect.element(effortMeter()).toHaveAttribute("aria-valuetext", expected);
      }
      expect(wheelOver(meter(), 100)).toBe(true);
      await expect.element(effortMeter()).toHaveAttribute("aria-valuetext", "Low");
      expect(storedReasoningEffort()).toBe("low");
    } finally {
      await screen.unmount();
    }
  });

  it("leaves wheel scrolling alone outside the bars", async () => {
    const screen = await mountBars(GPT_5_5, { reasoningEffort: "high" });
    try {
      await expect.element(effortMeter()).toBeVisible();
      const outside = page.getByTestId("composer-scroll-region").element();
      expect(wheelOver(outside, -100)).toBe(false);
      expect(
        wheelOver(page.getByRole("button", { name: "Change model and reasoning" }).element(), -100),
      ).toBe(false);
      expect(storedReasoningEffort()).toBe("high");
    } finally {
      await screen.unmount();
    }
  });

  it("hides the bars for a model without an effort ladder", async () => {
    const screen = await mountBars(CUSTOM_MODEL);
    try {
      await expect
        .element(page.getByRole("button", { name: "Change model and reasoning" }))
        .toBeVisible();
      expect(effortMeter().elements()).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });
});
