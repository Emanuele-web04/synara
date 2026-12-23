import "../../index.css";
import "../mates/kit/holobot.css";
import "../mates/thread/thread.css";
import {
  EventId,
  MessageId,
  ThreadId,
  TurnId,
  type ArtifactRequest,
  type InlineVisualActivityPayload,
  type OrchestrationThreadActivity,
} from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useStore } from "~/store";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useRightDockStore, selectRightDockState } from "~/rightDockStore";
import {
  buildBrowserAnnotationsPromptBlock,
  extractTrailingBrowserAnnotations,
} from "~/lib/browserAnnotations";
import { RIGHT_DOCK_PANE_SLOT_CLASS_NAME } from "../chat/RightDock";
import { createArtifactPaneOpener, libraryArtifactKey } from "./artifactPane";
import { MateBubble } from "../mates/thread/MateBubble";
import { ArtifactTurnCard } from "./ArtifactTurnCard";
import ArtifactDockPane from "./ArtifactDockPane";

vi.mock("~/lib/hosts/workspacePresentation", async (original) => ({
  ...(await original<typeof import("~/lib/hosts/workspacePresentation")>()),
  isDesktopPresentation: true,
}));
const openPlan = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
vi.mock("../mates/thread/chatLinks", () => ({ useOpenThreadLink: () => () => {} }));
vi.mock("../settings/BillingSettingsPanel", () => ({ useOpenSynaraPlan: () => openPlan }));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("~/nativeApi", async (original) => ({
  ...(await original<typeof import("~/nativeApi")>()),
  ensureNativeApi: () => ({
    orchestration: {
      artifact: rpc,
      getInlineVisual: async () => ({ html: "<h1>My local page</h1>" }),
    },
  }),
}));

const threadId = ThreadId.makeUnsafe("artifact-test");
const artifactId = "a".repeat(32);
const ownerScope = "b".repeat(64);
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
    artifactOwnerScope: ownerScope,
    artifactId,
    visualId: revision,
    height: 320,
    sha256: "a".repeat(64),
    byteLength: 42,
  },
};
beforeEach(() => {
  navigate.mockReset();
  openPlan.mockReset();
  rpc.mockReset().mockImplementation(async (request: ArtifactRequest) => {
    if (request.action === "preview" || request.action === "export")
      return {
        html: "<style>button{position:fixed;inset:0;width:100%;height:100%}</style><button>Report</button>",
      };
    return {
      publication:
        request.action === "publish"
          ? { url: "https://site.example/report", revision: request.revision }
          : null,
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
async function mount(granted = true, signedIn = granted, selected?: InlineVisualActivityPayload) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["server", "config"], {
    artifacts: { access: granted ? "granted" : "locked", signedIn, ownerScope },
  });
  if (selected) client.setQueryData(libraryArtifactKey(threadId, artifactId, ownerScope), selected);
  return render(
    <QueryClientProvider client={client}>
      <div className="relative h-[500px] w-[550px]" data-testid="dock-body">
        <div className={RIGHT_DOCK_PANE_SLOT_CLASS_NAME}>
          <ArtifactDockPane threadId={threadId} artifactId={artifactId} onClose={() => {}} />
        </div>
      </div>
    </QueryClientProvider>,
  );
}

it("opens a library revision outside the loaded activity window", async () => {
  useStore.setState({ activityByThreadId: {}, activityIdsByThreadId: {} });
  await mount(true, true, activity.payload as InlineVisualActivityPayload);
  await vi.waitFor(() =>
    expect(rpc).toHaveBeenCalledWith({ threadId, artifactId, revision, action: "preview" }),
  );
});

function rect(element: Element | null | undefined) {
  if (!element) throw new Error("missing element");
  const { left, top, right, bottom, width } = element.getBoundingClientRect();
  return { left, top, right, bottom, width };
}

function expectStackedUnderHeader(content: Element | null | undefined) {
  const body = rect(document.querySelector('[data-testid="dock-body"]'));
  const header = rect(document.querySelector('[data-testid="dock-body"] header'));
  const below = rect(content);
  expect(header).toMatchObject({ left: body.left, right: body.right, top: body.top });
  expect(below.left).toBe(body.left);
  expect(below.right).toBe(body.right);
  expect(below.top).toBeGreaterThanOrEqual(header.bottom);
  expect(below.bottom).toBe(body.bottom);
}

it("fills the dock under its header with the page, at every dock width", async () => {
  await mount();
  await expect.poll(() => document.querySelector("iframe")).not.toBeNull();
  expectStackedUnderHeader(document.querySelector("iframe"));
  const body = document.querySelector<HTMLElement>('[data-testid="dock-body"]')!;
  for (const width of ["320px", "900px"]) {
    body.style.width = width;
    await expect.poll(() => rect(document.querySelector("iframe")).width).toBe(rect(body).width);
    expectStackedUnderHeader(document.querySelector("iframe"));
  }
});

it("stacks the unavailable state under its header too", async () => {
  useStore.setState({ activityByThreadId: {}, activityIdsByThreadId: {} });
  await mount();
  await expect.element(page.getByText("Couldn’t load this artifact.")).toBeVisible();
  expectStackedUnderHeader(document.querySelector('[data-testid="dock-body"] header + *'));
});

it("renders a mate's artifact in the reply and opens its own thread only on click", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["server", "config"], {
    artifacts: { access: "granted", signedIn: true, ownerScope },
  });
  const text = ["Here’s your report.", "", "```synara-visual", revision, "```"].join("\n");
  const view = (artifacts?: InlineVisualActivityPayload[]) => (
    <QueryClientProvider client={client}>
      <div className="hb">
        <MateBubble
          threadId={threadId}
          text={text}
          artifacts={artifacts}
          onExpandImage={() => {}}
        />
      </div>
    </QueryClientProvider>
  );
  const screen = await render(view());
  await expect.element(page.getByText(revision)).toBeVisible();
  await screen.rerender(view([activity.payload as InlineVisualActivityPayload]));
  const open = page.getByRole("button", { name: "Open Report" });
  await expect.element(open).toBeVisible();
  expect(document.body.textContent).not.toContain(revision);
  expect(navigate).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
  expect(rpc.mock.calls.map(([request]) => request.action)).not.toContain("publish");
  await open.click();
  expect(selectRightDockState(threadId)(useRightDockStore.getState()).panes[0]).toMatchObject({
    kind: "artifact",
    artifactId,
  });
  expect(navigate).toHaveBeenCalledWith({ to: "/$threadId", params: { threadId }, search: {} });
});

it("opens once on its own chat, and leaves a closed pane closed for the rest of the turn", () => {
  const receive = createArtifactPaneOpener();
  const dock = () => selectRightDockState(threadId)(useRightDockStore.getState());
  receive(threadId, activity, ownerScope);
  expect(dock().panes[0]).toMatchObject({ kind: "artifact", artifactId });
  useRightDockStore.getState().closePane(threadId, dock().panes[0]!.id);
  receive(threadId, activity, ownerScope);
  expect(dock().panes).toHaveLength(0);
  receive(threadId, { ...activity, turnId: TurnId.makeUnsafe("t2") }, ownerScope);
  expect(dock().open).toBe(true);
});

it("selects an element and queues the creator's feedback as a removable annotation", async () => {
  await mount();
  await expect.element(page.getByRole("button", { name: "Comment on an element" })).toBeVisible();
  expect(document.querySelector("iframe")?.getAttribute("sandbox")).not.toContain("same-origin");
  await page.getByRole("button", { name: "Comment on an element" }).click();
  await page.getByRole("button", { name: "Select one or more elements to comment on" }).click();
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

it("toggles picks and adds one shared comment to every selected target", async () => {
  rpc.mockResolvedValueOnce({
    html: "<style>button,section{position:fixed;top:0;width:50%;height:100%}button{left:0}section{right:0}</style><button>Report</button><section>Totals</section>",
  });
  await mount();
  await page.getByRole("button", { name: "Comment on an element" }).click();
  const picker = page.getByRole("button", { name: "Select one or more elements to comment on" });
  const left = { position: { x: 80, y: 80 } };
  const right = { position: { x: 380, y: 80 } };
  const chips = page.getByTestId("browser-annotation-chip");
  await picker.click(left);
  await expect.element(chips.first()).toHaveTextContent("button");
  await page.getByTestId("composer-editor").fill("Align these");
  await picker.click(right);
  await expect.element(chips.nth(1)).toHaveTextContent("section");
  await picker.click(left);
  await expect.element(chips.first()).toHaveTextContent("section");
  await page.getByRole("button", { name: "Remove browser annotation 1" }).click();
  await expect.element(chips).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Add to chat" })).toBeDisabled();
  // Fire both before the iframe can respond to either pick.
  const overlay = picker.element();
  const bounds = overlay.getBoundingClientRect();
  for (const { position } of [left, right]) {
    overlay.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        clientX: bounds.left + position.x,
        clientY: bounds.top + position.y,
      }),
    );
  }
  await expect.element(chips.nth(1)).toHaveTextContent("section");
  await userEvent.keyboard("{Enter}");
  const annotations =
    useComposerDraftStore.getState().draftsByThreadId[threadId]?.browserAnnotations;
  expect(annotations).toMatchObject([
    { ordinal: 1, tagName: "button", comment: "Align these", fingerprint: revision },
    { ordinal: 2, tagName: "section", comment: "Align these", fingerprint: revision },
  ]);
});

it("requires a deliberate publication, shares the precise revision and revokes it", async () => {
  await mount();
  await page.getByRole("button", { name: "Share" }).click();
  await expect.element(page.getByRole("button", { name: "Publish page" })).toBeVisible();
  expect(rpc.mock.calls.map(([r]) => r.action)).toEqual(["preview", "status"]);
  await page.getByRole("button", { name: "Publish page" }).click();
  await expect.element(page.getByText("https://site.example/report")).toBeVisible();
  expect(rpc).toHaveBeenCalledWith({
    threadId,
    artifactId,
    revision,
    action: "publish",
    expectedPublicationUrl: null,
  });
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

async function mountCard(granted: boolean, shareRequested = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["server", "config"], {
    artifacts: {
      access: granted ? "granted" : "locked",
      signedIn: true,
      scope: "card",
      ownerScope,
    },
  });
  const visual = {
    ...(activity.payload as InlineVisualActivityPayload),
    format: "website" as const,
    shareRequested,
  };
  useStore.setState({
    activityByThreadId: {
      [threadId]: { art: { ...activity, payload: JSON.parse(JSON.stringify(visual)) } },
    },
  });
  await render(
    <QueryClientProvider client={client}>
      <ArtifactTurnCard visual={visual} artifactId={artifactId} threadId={threadId} />
    </QueryClientProvider>,
  );
  await expect.element(page.getByText("HTML · Local")).toBeVisible();
  await expect.poll(() => document.querySelector("iframe")?.srcdoc).toContain("My local page");
}
it("keeps Open free and dismisses the publishing dialog without sharing the website", async () => {
  await mountCard(false);
  expect(document.body.textContent).not.toContain("Upgrade to Alto");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  expect(selectRightDockState(threadId)(useRightDockStore.getState()).open).toBe(true);
  await page.getByRole("button", { name: "Make public" }).click();
  const dialog = page.getByRole("dialog", { name: "Publish with Synara Alto" });
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByTestId("artifact-website-hero")).toBeVisible();
  await expect.element(dialog).toHaveTextContent("Your website is saved locally.");
  expect(dialog.element().querySelector("iframe")).toBeNull();
  await dialog.getByRole("button", { name: "Keep local" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(page.getByText("HTML · Local")).toBeVisible();
  expect(openPlan).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});
it("only opens the plan screen after an explicit upgrade click", async () => {
  await mountCard(false);
  const trigger = page.getByRole("button", { name: "Make public" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Publish with Synara Alto" });
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(openPlan).not.toHaveBeenCalled();
  await trigger.click();
  await dialog.getByRole("button", { name: "Upgrade to Alto" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(openPlan).toHaveBeenCalledTimes(1);
  expect(rpc).not.toHaveBeenCalled();
});
it("shows the same dismissible publishing dialog in a signed-out local dock", async () => {
  const local = {
    ...activity,
    payload: { ...(activity.payload as Record<string, string>), format: "website" },
  };
  useStore.setState({ activityByThreadId: { [threadId]: { art: local } } });
  await mount(false);
  await page.getByRole("button", { name: "Make public" }).click();
  const dialog = page.getByRole("dialog", { name: "Publish with Synara Alto" });
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(openPlan).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});
it("shows a local-only message after an explicit sharing request without Alto", async () => {
  await mountCard(false, true);
  await expect.element(page.getByText(/Your website stays local/)).toBeVisible();
  expect(rpc).not.toHaveBeenCalled();
});
it("keeps the original local card after switching to a different Alto account", async () => {
  const local = {
    ...activity,
    id: EventId.makeUnsafe("local"),
    payload: {
      ...(activity.payload as Record<string, string>),
      format: "website",
      title: "Local original",
    },
  };
  useStore.setState({
    activityByThreadId: { [threadId]: { local, art: activity } },
    activityIdsByThreadId: { [threadId]: ["local", "art"] },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["server", "config"], {
    artifacts: { access: "granted", signedIn: true, scope: "changed", ownerScope: "c".repeat(64) },
  });
  await render(
    <QueryClientProvider client={client}>
      <ArtifactDockPane threadId={threadId} artifactId={artifactId} onClose={() => {}} />
    </QueryClientProvider>,
  );
  await expect.element(page.getByText("Local original")).toBeVisible();
  expect(rpc).not.toHaveBeenCalled();
});
it("converts in place and shows published status only after Publish page", async () => {
  await mountCard(true);
  await page.getByRole("button", { name: "Make public" }).click();
  expect(rpc).toHaveBeenCalledExactlyOnceWith({
    threadId,
    artifactId,
    revision,
    action: "convert",
  });
  const convertedRevision = "vis_" + "2".repeat(32);
  const converted = {
    ...activity,
    payload: {
      ...(activity.payload as Record<string, string>),
      converted: true,
      visualId: convertedRevision,
    },
  };
  useStore.setState({ activityByThreadId: { [threadId]: { art: converted } } });
  await expect.element(page.getByText("Artifact · Private")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Publish page" })).toBeVisible();
  expect(rpc.mock.calls.some(([r]) => r.action === "publish")).toBe(false);
  await page.getByRole("button", { name: "Publish page" }).click();
  await expect.element(page.getByText("Artifact · Published")).toBeVisible();
  expect(rpc).toHaveBeenCalledWith({
    threadId,
    artifactId,
    revision: convertedRevision,
    action: "publish",
    expectedPublicationUrl: null,
  });
  await page.getByRole("button", { name: "Revoke link" }).click();
  await expect.element(page.getByText("Artifact · Private")).toBeVisible();
});
it("allows export after expiry while disabling commenting and publication", async () => {
  await mount(false, true);
  await expect.element(page.getByRole("button", { name: "Export HTML" })).toBeVisible();
  expect(rpc).toHaveBeenCalledWith({ threadId, artifactId, revision, action: "export" });
  expect(document.body.textContent).toContain("Renew Alto");
  expect(page.getByRole("button", { name: "Comment on an element" }).query()).toBeNull();
  await page.getByRole("button", { name: "Share" }).click();
  await expect.element(page.getByText("This artifact is private.")).toBeVisible();
  expect(page.getByRole("button", { name: "Publish page" }).query()).toBeNull();
});
