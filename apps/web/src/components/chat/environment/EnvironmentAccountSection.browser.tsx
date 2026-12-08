import "../../../index.css";

import type { ProviderAccountView, ProviderAccountsSnapshot, ThreadId } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { emitWsTransportState, trackWsTurnSettlement } from "~/wsTransportEvents";

const harness = vi.hoisted(() => ({
  rebindThread: vi.fn(async () => undefined),
  getThreadBinding: vi.fn(),
  getSnapshot: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("~/nativeApi", () => {
  const api = {
    providerAccounts: {
      getThreadBinding: harness.getThreadBinding,
      getSnapshot: harness.getSnapshot,
      rebindThread: harness.rebindThread,
    },
  };
  return { readNativeApi: () => api, ensureNativeApi: () => api };
});

vi.mock("~/components/ui/toast", () => ({
  toastManager: { add: harness.toast },
}));

import { EnvironmentAccountSection } from "./EnvironmentAccountSection";

const threadId = "thread-1" as ThreadId;
const account: ProviderAccountView = {
  provider: "codex",
  ordinal: 2,
  instanceId: "managed-codex-2",
  displayName: "Work",
  createdAt: "2026-01-02T00:00:00.000Z",
  agent: { generation: 2, authMethod: "oauth", state: "connected" },
};

function snapshot(accounts: ProviderAccountView[], hiddenAccounts?: ProviderAccountView[]) {
  return {
    providers: [
      {
        provider: "codex",
        activeOrdinal: 0,
        accounts,
        ...(hiddenAccounts ? { hiddenAccounts } : {}),
        capabilities: {
          agent: { apiKey: "supported", oauth: "supported" },
          app: { oauth: "unsupported", supportLevel: "unsupported" },
        },
      },
    ],
  } satisfies ProviderAccountsSnapshot;
}

function section(enabled = true) {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <EnvironmentAccountSection threadId={threadId} enabled={enabled} />
    </QueryClientProvider>,
  );
}

function renewButton() {
  return page.getByRole("button", { name: "Use reconnected account" });
}

function confirmation() {
  return page.getByRole("alertdialog", { name: "Use reconnected account?" });
}

beforeEach(() => {
  emitWsTransportState("open");
  harness.rebindThread.mockClear();
  harness.getThreadBinding.mockReset().mockResolvedValue({
    binding: {
      provider: "codex",
      ordinal: 2,
      instanceId: "managed-codex-2",
      boundInstanceId: "codex",
      agentGeneration: 1,
    },
  });
  harness.getSnapshot.mockReset().mockResolvedValue(snapshot([account]));
  harness.toast.mockClear();
});

it("sends the exact generations only after replay warning confirmation", async () => {
  await section();
  await renewButton().click();
  const dialog = confirmation();
  await expect
    .element(dialog)
    .toHaveTextContent(
      "Synara will start a fresh provider session and may send this chat’s retained conversation history on the next turn.",
    );
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  ((await cancel.element()) as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(harness.rebindThread).not.toHaveBeenCalled();
  expect(harness.getThreadBinding).toHaveBeenCalledExactlyOnceWith({ threadId });

  await renewButton().click();
  await dialog.getByRole("button", { name: "Use reconnected account" }).click();
  await vi.waitFor(() =>
    expect(harness.rebindThread).toHaveBeenCalledExactlyOnceWith({
      threadId,
      provider: "codex",
      ordinal: 2,
      expectedGeneration: 1,
      targetGeneration: 2,
      expectedInstanceId: "codex",
    }),
  );
});

it("does not offer renewal while the caller marks the chat active", async () => {
  await section(false);
  await expect.element(renewButton()).not.toBeInTheDocument();
  expect(harness.getThreadBinding).not.toHaveBeenCalled();
});

it("does not offer renewal for a hidden account", async () => {
  harness.getSnapshot.mockResolvedValue(snapshot([], [account]));
  await section();
  await vi.waitFor(() => expect(harness.getSnapshot).toHaveBeenCalled());
  await expect.element(renewButton()).not.toBeInTheDocument();
});

it("does not show a cached-looking offer after a paired session is refused", async () => {
  harness.getThreadBinding.mockRejectedValue(new Error("Only the owner can manage accounts"));
  await section();
  await vi.waitFor(() => expect(harness.getThreadBinding).toHaveBeenCalled());
  await expect.element(renewButton()).not.toBeInTheDocument();
  expect(harness.getSnapshot).not.toHaveBeenCalled();
});

it("requires fresh confirmation when the target generation changes during the prompt", async () => {
  await section();
  await renewButton().click();
  harness.getSnapshot.mockResolvedValue(
    snapshot([{ ...account, agent: { generation: 3, authMethod: "oauth", state: "connected" } }]),
  );
  await confirmation().getByRole("button", { name: "Use reconnected account" }).click();
  await vi.waitFor(() => expect(harness.toast).toHaveBeenCalled());
  expect(harness.rebindThread).not.toHaveBeenCalled();
});

it("discards confirmation if the transport disconnects and returns", async () => {
  await section();
  await renewButton().click();
  emitWsTransportState("closed");
  emitWsTransportState("open");
  await expect.element(confirmation()).not.toBeInTheDocument();
  expect(harness.rebindThread).not.toHaveBeenCalled();
});

it("discards confirmation when a send starts settling on that chat", async () => {
  await section();
  await renewButton().click();
  const settle = trackWsTurnSettlement(threadId);
  try {
    await expect.element(confirmation()).not.toBeInTheDocument();
    await expect.element(renewButton()).not.toBeInTheDocument();
    expect(harness.rebindThread).not.toHaveBeenCalled();
  } finally {
    settle();
  }
});
