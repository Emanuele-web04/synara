// FILE: GitWorkingTreeDetail.browser.tsx
// Purpose: Exercises the working-tree detail's per-file context menu, including discard.
// Layer: Browser UI test

import "../../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { GitWorkingTreeDetail } from "./GitWorkingTreeDetail";

const harness = vi.hoisted(() => ({
  readWorkingTreeDiff: vi.fn(),
  discardFiles: vi.fn(),
  stageFiles: vi.fn(),
  unstageFiles: vi.fn(),
  contextMenuShow: vi.fn(),
  confirm: vi.fn(),
  toastAdd: vi.fn(),
}));

vi.mock("~/nativeApi", () => {
  const api = {
    git: {
      readWorkingTreeDiff: harness.readWorkingTreeDiff,
      discardFiles: harness.discardFiles,
      stageFiles: harness.stageFiles,
      unstageFiles: harness.unstageFiles,
    },
    contextMenu: { show: harness.contextMenuShow },
    dialogs: { confirm: harness.confirm },
  };
  return { ensureNativeApi: () => api, readNativeApi: () => api };
});

vi.mock("~/components/ui/toast", () => ({
  toastManager: { add: harness.toastAdd },
}));

const PATCH = [
  "diff --git a/a.ts b/a.ts",
  "index 0000001..0000002 100644",
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -1,2 +1,2 @@",
  " const shared = 1;",
  "-const a = 1;",
  "+const a = 2;",
].join("\n");

const PATCH_IN_B_FOLDER = [
  "diff --git a/b/notes.txt b/b/notes.txt",
  "index 0000001..0000002 100644",
  "--- a/b/notes.txt",
  "+++ b/b/notes.txt",
  "@@ -1,1 +1,1 @@",
  "-old",
  "+new",
].join("\n");

const RENAME_IN_B_FOLDER = [
  "diff --git a/b/old.txt b/b/new.txt",
  "similarity index 100%",
  "rename from b/old.txt",
  "rename to b/new.txt",
].join("\n");

// Git leaves the path unquoted and terminates it with a TAB because the real
// file name ends with a space that must reach the discard request unchanged.
const PATCH_WITH_TRAILING_SPACE = [
  "diff --git a/notes  b/notes ",
  "new file mode 100644",
  "index 0000000..c1b0730",
  "--- /dev/null",
  "+++ b/notes \t",
  "@@ -0,0 +1 @@",
  "+x",
  "\\ No newline at end of file",
].join("\n");

// Git quotes a non-ASCII name and escapes its bytes; the row and the discard
// request must both use the decoded `café.txt`.
const PATCH_QUOTED_NON_ASCII = [
  'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
  "index 5626abf..f719efd 100644",
  '--- "a/caf\\303\\251.txt"',
  '+++ "b/caf\\303\\251.txt"',
  "@@ -1 +1 @@",
  "-one",
  "+two",
].join("\n");

const clients: QueryClient[] = [];

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <GitWorkingTreeDetail
        cwd="/repo"
        scope="unstaged"
        onScopeChange={() => undefined}
        theme="light"
        expanded={false}
        onToggleExpanded={() => undefined}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("GitWorkingTreeDetail", () => {
  it("discards a file from its context menu after confirmation", async () => {
    harness.readWorkingTreeDiff.mockResolvedValue({ patch: PATCH, truncated: false });
    harness.contextMenuShow.mockResolvedValue("discard");
    harness.confirm.mockResolvedValue(true);
    harness.discardFiles.mockResolvedValue({ ok: true });
    const screen = await mount();
    const row = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-diff-file-path="a.ts"]');
      expect(element).not.toBeNull();
      return element!;
    });
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );

    await vi.waitFor(() =>
      expect(harness.discardFiles).toHaveBeenCalledWith({ cwd: "/repo", paths: ["a.ts"] }),
    );
    await screen.unmount();
  });

  it("keeps a real b/ folder when discarding a file", async () => {
    harness.readWorkingTreeDiff.mockResolvedValue({ patch: PATCH_IN_B_FOLDER, truncated: false });
    harness.contextMenuShow.mockResolvedValue("discard");
    harness.confirm.mockResolvedValue(true);
    harness.discardFiles.mockResolvedValue({ ok: true });
    const screen = await mount();
    const row = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-diff-file-path="b/notes.txt"]');
      expect(element).not.toBeNull();
      return element!;
    });
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );

    await vi.waitFor(() =>
      expect(harness.discardFiles).toHaveBeenCalledWith({
        cwd: "/repo",
        paths: ["b/notes.txt"],
      }),
    );
    await screen.unmount();
  });

  it("discards both sides of a rename inside a real b/ folder", async () => {
    harness.readWorkingTreeDiff.mockResolvedValue({ patch: RENAME_IN_B_FOLDER, truncated: false });
    harness.contextMenuShow.mockResolvedValue("discard");
    harness.confirm.mockResolvedValue(true);
    harness.discardFiles.mockResolvedValue({ ok: true });
    const screen = await mount();
    const row = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-diff-file-path="b/new.txt"]');
      expect(element).not.toBeNull();
      return element!;
    });
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );

    await vi.waitFor(() =>
      expect(harness.discardFiles).toHaveBeenCalledWith({
        cwd: "/repo",
        paths: ["b/new.txt", "b/old.txt"],
      }),
    );
    // The confirmation names both sides, because discarding a rename restores the source.
    expect(harness.confirm).toHaveBeenCalledWith(
      "Discard the rename to b/new.txt and restore its source b/old.txt? Changes to both are lost, and this cannot be undone.",
    );
    await screen.unmount();
  });

  it("discards a file whose name ends with a space", async () => {
    harness.readWorkingTreeDiff.mockResolvedValue({
      patch: PATCH_WITH_TRAILING_SPACE,
      truncated: false,
    });
    harness.contextMenuShow.mockResolvedValue("discard");
    harness.confirm.mockResolvedValue(true);
    harness.discardFiles.mockResolvedValue({ ok: true });
    const screen = await mount();
    const row = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-diff-file-path="notes "]');
      expect(element).not.toBeNull();
      return element!;
    });
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );

    await vi.waitFor(() =>
      expect(harness.discardFiles).toHaveBeenCalledWith({ cwd: "/repo", paths: ["notes "] }),
    );
    // A new file in the unstaged patch is untracked; discard deletes it, so say so.
    expect(harness.confirm).toHaveBeenCalledWith(
      "Delete the untracked file notes ? This cannot be undone.",
    );
    await screen.unmount();
  });

  it("discards a file with a git-quoted non-ASCII name", async () => {
    harness.readWorkingTreeDiff.mockResolvedValue({
      patch: PATCH_QUOTED_NON_ASCII,
      truncated: false,
    });
    harness.contextMenuShow.mockResolvedValue("discard");
    harness.confirm.mockResolvedValue(true);
    harness.discardFiles.mockResolvedValue({ ok: true });
    const screen = await mount();
    const row = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-diff-file-path="café.txt"]');
      expect(element).not.toBeNull();
      return element!;
    });
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );

    await vi.waitFor(() =>
      expect(harness.discardFiles).toHaveBeenCalledWith({ cwd: "/repo", paths: ["café.txt"] }),
    );
    await screen.unmount();
  });

  it("reports a failed discard with an error toast", async () => {
    harness.readWorkingTreeDiff.mockResolvedValue({ patch: PATCH, truncated: false });
    harness.contextMenuShow.mockResolvedValue("discard");
    harness.confirm.mockResolvedValue(true);
    harness.discardFiles.mockRejectedValue(new Error("Unable to create index.lock"));
    const screen = await mount();
    const row = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-diff-file-path="a.ts"]');
      expect(element).not.toBeNull();
      return element!;
    });
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );

    await vi.waitFor(() =>
      expect(harness.toastAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          description: "Unable to create index.lock",
        }),
      ),
    );
    await screen.unmount();
  });

  it("does not discard when the confirmation is cancelled", async () => {
    harness.readWorkingTreeDiff.mockResolvedValue({ patch: PATCH, truncated: false });
    harness.contextMenuShow.mockResolvedValue("discard");
    harness.confirm.mockResolvedValue(false);
    const screen = await mount();
    const row = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-diff-file-path="a.ts"]');
      expect(element).not.toBeNull();
      return element!;
    });
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );

    await vi.waitFor(() => expect(harness.confirm).toHaveBeenCalled());
    expect(harness.discardFiles).not.toHaveBeenCalled();
    await screen.unmount();
  });
});
