import { ThreadId } from "@synara/contracts";
import { flushSync } from "react-dom";
import { beforeEach, expect, it } from "vitest";
import { renderHook } from "vitest-browser-react";

import type { AppSettings } from "../appSettings";
import { useComposerDraftStore } from "../composerDraftStore";
import { resetComposerDraftStore } from "../composerDraftStoreTestFixtures";
import { useScratchComposerDraft } from "./useScratchComposerDraft";

beforeEach(() => resetComposerDraftStore());

it("keeps custom provider instances distinct while restoring and changing a scratch model", async () => {
  const personal = { driver: "codex", displayName: "Personal", enabled: true } as const;
  const settings: Pick<
    AppSettings,
    "codexAccounts" | "codexHomePath" | "selectedCodexAccountId" | "providerInstances"
  > = {
    codexAccounts: [],
    codexHomePath: "",
    selectedCodexAccountId: "default",
    providerInstances: {
      codex_work: { driver: "codex", displayName: "Work", enabled: true },
      codex_personal: personal,
    },
  };
  useComposerDraftStore
    .getState()
    .setModelSelectionAndSticky(ThreadId.makeUnsafe("previous-chat"), {
      provider: "codex",
      instanceId: "codex_work",
      model: "gpt-5.4",
      options: { reasoningEffort: "high" },
    });
  const hook = await renderHook(
    (current: typeof settings = settings) =>
      useScratchComposerDraft({
        newChatDefault: { defaultProvider: "claudeAgent", defaultProviderInstanceId: null },
        settings: current,
      }),
    { initialProps: settings },
  );
  try {
    expect(hook.result.current).toMatchObject({
      selectedProvider: "codex",
      selectedProviderInstanceId: "codex_work",
      selectedModel: "gpt-5.4",
      selectedProviderModelOptions: { reasoningEffort: "high" },
    });
    // A temporarily missing account must not select a billable sibling.
    await hook.rerender({
      ...settings,
      providerInstances: { codex_personal: personal },
    });
    expect(hook.result.current.selectedProviderInstanceId).toBe("codex_work");
    await hook.rerender(settings);
    flushSync(() =>
      hook.result.current.handleProviderModelChange("codex", "gpt-5.4-mini", "codex_personal"),
    );
    expect(hook.result.current).toMatchObject({
      selectedProvider: "codex",
      selectedProviderInstanceId: "codex_personal",
      selectedModel: "gpt-5.4-mini",
    });
    expect(useComposerDraftStore.getState().stickyModelSelectionByProvider.codex_work?.model).toBe(
      "gpt-5.4",
    );
    expect(
      useComposerDraftStore.getState().stickyModelSelectionByProvider.codex_personal?.model,
    ).toBe("gpt-5.4-mini");
  } finally {
    await hook.unmount();
  }
});

it("pins the saved new-chat account on a scratch chat while that account is missing", async () => {
  const settings: Pick<
    AppSettings,
    "codexAccounts" | "codexHomePath" | "selectedCodexAccountId" | "providerInstances"
  > = {
    codexAccounts: [],
    codexHomePath: "",
    selectedCodexAccountId: "default",
    providerInstances: {
      codex_personal: { driver: "codex", displayName: "Personal", enabled: true },
    },
  };
  const hook = await renderHook(() =>
    useScratchComposerDraft({
      newChatDefault: { defaultProvider: "codex", defaultProviderInstanceId: "codex_work" },
      settings,
    }),
  );
  try {
    expect(hook.result.current.selectedProviderInstanceId).toBe("codex_work");
  } finally {
    await hook.unmount();
  }
});
