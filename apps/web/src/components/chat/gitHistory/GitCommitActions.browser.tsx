// FILE: GitCommitActions.browser.tsx
// Purpose: Exercises the commit action surface shared by the history row and detail menus.
// Layer: Browser UI test

import "../../../index.css";

import type { GitHistoryCommit } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { useGitCommitActions } from "./useGitCommitActions";

const clipboard = vi.hoisted(() => ({ copy: vi.fn() }));
const native = vi.hoisted(() => ({
  api: {
    git: {
      githubRepository: vi.fn(async () => ({ repository: null, repositories: [] })),
    },
  },
}));

vi.mock("~/hooks/useCopyToClipboard", () => ({
  copyTextToClipboard: clipboard.copy,
  useCopyToClipboard: () => ({ copyToClipboard: clipboard.copy, isCopied: false }),
}));

vi.mock("~/nativeApi", () => ({
  ensureNativeApi: () => native.api,
  readNativeApi: () => native.api,
}));

const commit: GitHistoryCommit = {
  sha: "a".repeat(40),
  shortSha: "aaaaaaa",
  parents: [],
  subject: "Add feature",
  authorName: "Ada",
  authorEmail: "ada@example.com",
  committedAt: "2025-01-02T03:04:05+02:00",
  refs: [],
};

function Harness() {
  const actions = useGitCommitActions({ cwd: "/repo" });
  const copyGroup = actions.items.find((item) => item.id === "copy");
  const copySubject = copyGroup?.children?.find((item) => item.id === "copy-subject");
  return (
    <>
      <span data-testid="action-ids">{actions.items.map((item) => item.id).join(",")}</span>
      <span data-testid="copy-children">
        {copyGroup?.children?.map((item) => item.id).join(",")}
      </span>
      <button
        type="button"
        onClick={() => {
          if (copySubject) void actions.run(commit, copySubject.id);
        }}
      >
        Copy subject
      </button>
    </>
  );
}

const clients: QueryClient[] = [];

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  clipboard.copy.mockClear();
  document.body.innerHTML = "";
});

describe("useGitCommitActions", () => {
  it("groups the copy variants under one parent row", async () => {
    const screen = await mount();

    await expect
      .element(page.getByTestId("action-ids"))
      .toHaveTextContent("checkout,create-branch,create-tag,cherry-pick,revert,copy");
    await expect
      .element(page.getByTestId("copy-children"))
      .toHaveTextContent("copy-subject,copy-sha");
    await screen.unmount();
  });

  it("copies the commit subject from the group", async () => {
    const screen = await mount();

    await page.getByRole("button", { name: "Copy subject" }).click();

    await vi.waitFor(() => expect(clipboard.copy).toHaveBeenCalledWith(commit.subject, undefined));
    await screen.unmount();
  });
});
