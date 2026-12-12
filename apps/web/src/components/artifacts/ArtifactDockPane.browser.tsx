import "../../index.css";
import {
  EventId,
  MessageId,
  ThreadId,
  TurnId,
  type ArtifactRequest,
  type OrchestrationThreadActivity,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useStore } from "~/store";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useRightDockStore, selectRightDockState } from "~/rightDockStore";
import {
  buildBrowserAnnotationsPromptBlock,
  extractTrailingBrowserAnnotations,
} from "~/lib/browserAnnotations";
import { createArtifactPaneOpener } from "./artifactPane";
import ArtifactDockPane from "./ArtifactDockPane";

vi.mock("~/lib/hosts/workspacePresentation", async (original) => ({
  ...(await original<typeof import("~/lib/hosts/workspacePresentation")>()),
  isDesktopPresentation: true,
}));
vi.mock("../settings/BillingSettingsPanel", () => ({ useOpenSynaraPlan: () => () => {} }));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("~/nativeApi", async (original) => ({
  ...(await original<typeof import("~/nativeApi")>()),
  ensureNativeApi: () => ({ orchestration: { artifact: rpc } }),
}));

const threadId = ThreadId.makeUnsafe("artifact-test");
const artifactId = "a".repeat(32);
const revision = "vis_" + "1".repeat(32);
const activity: OrchestrationThreadActivity = {
  id: EventId.makeUnsafe("art"),
  tone: "info",
  kind: "visual.shown",
  summary: "Report",
  createdAt: "2026-12-01T10:00:00Z",
  turnId: TurnId.makeUnsafe("t1"),
  payload: {
    title: "Report",
    format: "artifact",
    artifactId,
    visualId: revision,
    height: 320,
    sha256: "a".repeat(64),
    byteLength: 42,
  },
};
beforeEach(() => {
  rpc.mockReset().mockImplementation(async (request: ArtifactRequest) => {
    if (request.action === "preview")
      return {
        html: "<style>button{position:fixed;inset:0;width:100%;height:100%}</style><button>Report</button>",
      };
    return {
      publication:
        request.action === "publish" ? { url: "https://site.example/report", revision } : null,
    };
  });
  useStore.setState({
    activityByThreadId: { [threadId]: { art: activity } },
    activityIdsByThreadId: { [threadId]: ["art"] },
  });
});
afterEach(() => {
  useStore.setState(useStore.getInitialState(), true);
  useRightDockStore.setState(useRightDockStore.getInitialState(), true);
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  vi.restoreAllMocks();
});
async function mount(granted = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["server", "config"], {
    artifacts: { access: granted ? "granted" : "locked" },
  });
  return render(
    <QueryClientProvider client={client}>
      <div className="flex h-[500px] w-[550px] flex-col">
        <ArtifactDockPane threadId={threadId} artifactId={artifactId} onClose={() => {}} />
      </div>
    </QueryClientProvider>,
  );
}

it("opens once on its own chat, and leaves a closed pane closed for the rest of the turn", () => {
  const receive = createArtifactPaneOpener();
  const dock = () => selectRightDockState(threadId)(useRightDockStore.getState());
  receive(threadId, activity);
  expect(dock().panes[0]).toMatchObject({ kind: "artifact", artifactId });
  useRightDockStore.getState().closePane(threadId, dock().panes[0]!.id);
  receive(threadId, activity);
  expect(dock().panes).toHaveLength(0);
  receive(threadId, { ...activity, turnId: TurnId.makeUnsafe("t2") });
  expect(dock().open).toBe(true);
});

it("selects an element and queues the creator's feedback as a removable annotation", async () => {
  await mount();
  await expect.element(page.getByRole("button", { name: "Comment on an element" })).toBeVisible();
  expect(document.querySelector("iframe")?.getAttribute("sandbox")).not.toContain("same-origin");
  await page.getByRole("button", { name: "Comment on an element" }).click();
  await page.getByRole("button", { name: "Select an element to comment on" }).click();
  await page.getByRole("textbox").fill("Show totals");
  await page.getByRole("button", { name: "Add to chat" }).click();
  const annotations =
    useComposerDraftStore.getState().draftsByThreadId[threadId]!.browserAnnotations;
  expect(annotations).toMatchObject([
    { tagName: "button", comment: "Show totals", tabId: `artifact:${artifactId}` },
  ]);
  const id = MessageId.makeUnsafe("m1");
  const block = buildBrowserAnnotationsPromptBlock(annotations, id);
  expect(block).toContain("synara_read_artifact");
  expect(extractTrailingBrowserAnnotations(block, id).annotations).toEqual(annotations);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("requires a deliberate publication, shares the precise revision and revokes it", async () => {
  await mount();
  await page.getByRole("button", { name: "Share" }).click();
  await expect.element(page.getByRole("button", { name: "Publish page" })).toBeVisible();
  expect(rpc.mock.calls.map(([r]) => r.action)).toEqual(["preview", "status"]);
  await page.getByRole("button", { name: "Publish page" }).click();
  await expect.element(page.getByText("https://site.example/report")).toBeVisible();
  expect(rpc).toHaveBeenCalledWith({ threadId, artifactId, revision, action: "publish" });
  await page.getByRole("button", { name: "Revoke link" }).click();
  await expect.element(page.getByRole("button", { name: "Publish page" })).toBeVisible();
  expect(rpc).toHaveBeenLastCalledWith({ threadId, artifactId, revision, action: "revoke" });
});

it("keeps locked pages out of the frame", async () => {
  await mount(false);
  await expect
    .element(page.getByText("Creating and editing artifacts requires Synara Alto."))
    .toBeVisible();
  expect(rpc).not.toHaveBeenCalled();
  expect(document.querySelector("iframe")).toBeNull();
});
