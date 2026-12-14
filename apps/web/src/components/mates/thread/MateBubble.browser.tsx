import "../../../index.css";
import "../kit/holobot.css";
import "./thread.css";

import { ThreadId, type NativeApi } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { setupWorker } from "msw/browser";
import type { ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { fetchExecutionImageResourceUrl, isDesktopFrameResourceUrl } from "~/lib/wsHttpUrl";
import { useMatesStore } from "~/mates/matesStore";

vi.mock("~/lib/wsHttpUrl", { spy: true });
vi.mock("./chatLinks", () => ({ useOpenThreadLink: () => () => {} }));

import { MateBubble } from "./MateBubble";

const THREAD = ThreadId.makeUnsafe("thread-mate");
const REPLY =
  "Gli occhi ora seguono la curvatura della testa su desktop e web. " +
  "[Prima](/tmp/mascot-eyes/before-zoom-light.png) · " +
  "[Dopo](/tmp/mascot-eyes/after-zoom-light.png) · " +
  "[Dark](/tmp/mascot-eyes/after-zoom-dark.png) " +
  "Test superati in Chromium, ancora da verificare nell'app reale.";

const canvas = new OffscreenCanvas(320, 200);
canvas.getContext("2d")!.fillRect(0, 0, 320, 200);
const png = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
const grants = new Map<string, string>();
const requests: string[] = [];
let nextGrant = 0;
const createLocalFilePreviewGrant = vi.fn(async ({ path }: { path: string }) => {
  if (path.includes("missing")) throw new Error("Preview file not found.");
  const grant = `grant-${++nextGrant}`;
  grants.set(grant, path);
  return { grant, expiresAt: new Date(Date.now() + 120_000).toISOString() };
});
const worker = setupWorker(
  http.get("*/api/local-image", ({ request }) => {
    const url = new URL(request.url);
    const path = url.searchParams.get("path") ?? "";
    requests.push(path);
    return grants.get(url.searchParams.get("grant") ?? "") === path
      ? new HttpResponse(png.slice(), { headers: { "Content-Type": "image/png" } })
      : new HttpResponse(null, { status: 404 });
  }),
);
let client: QueryClient;
let previousNativeApi: PropertyDescriptor | undefined;

function inThread(ui: ReactNode) {
  return (
    <QueryClientProvider client={client}>
      <div className="hb" style={{ width: 560 }}>
        {ui}
      </div>
    </QueryClientProvider>
  );
}

async function expectAllReady(count: number) {
  await vi.waitFor(
    () => {
      const frames = [...document.querySelectorAll(".reply-image .chat-generated-image")];
      expect(frames).toHaveLength(count);
      for (const frame of frames) expect(frame.getAttribute("data-status")).toBe("ready");
    },
    { timeout: 5_000 },
  );
}

beforeAll(async () => {
  await worker.start({ quiet: true, onUnhandledRequest: "bypass" });
});
afterAll(() => worker.stop());
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  previousNativeApi = Object.getOwnPropertyDescriptor(window, "nativeApi");
  Object.defineProperty(window, "nativeApi", {
    configurable: true,
    value: { projects: { createLocalFilePreviewGrant } } as unknown as NativeApi,
  });
  grants.clear();
  requests.length = 0;
  vi.clearAllMocks();
});
afterEach(() => {
  worker.resetHandlers();
  client.clear();
  useMatesStore.setState(useMatesStore.getInitialState(), true);
  if (previousNativeApi) Object.defineProperty(window, "nativeApi", previousNativeApi);
  else Reflect.deleteProperty(window, "nativeApi");
});

describe("MateBubble pictures", () => {
  it("shows a reply's image links as labeled previews under the words, opening the viewer", async () => {
    const onExpandImage = vi.fn();
    await render(
      inThread(<MateBubble text={REPLY} threadId={THREAD} onExpandImage={onExpandImage} />),
    );
    await expect
      .element(page.getByText("su desktop e web. Test superati in Chromium", { exact: false }))
      .toBeVisible();
    const bubble = document.querySelector(".bubble--mate")!;
    expect(bubble.textContent).not.toContain("·");
    expect(bubble.textContent).not.toContain("Prima");

    const group = page.getByRole("group", { name: "Images in this reply" });
    await expect.element(group).toBeVisible();
    await expectAllReady(3);
    expect(
      [...document.querySelectorAll(".reply-image__label")].map((label) => label.textContent),
    ).toEqual(["Prima", "Dopo", "Dark"]);
    // The previews sit under the bubble, not inside it.
    const bubbleBox = bubble.getBoundingClientRect();
    const groupBox = document.querySelector(".reply-images")!.getBoundingClientRect();
    expect(groupBox.top).toBeGreaterThanOrEqual(bubbleBox.bottom);

    await page.getByRole("button", { name: "Preview Dopo" }).click();
    await vi.waitFor(() => expect(onExpandImage).toHaveBeenCalledOnce());
    expect(onExpandImage.mock.calls[0]![0]).toMatchObject({
      images: [{ name: "after-zoom-light.png" }],
      index: 0,
    });

    // Keyboard: the previews are buttons in reading order.
    const dark = page.getByRole("button", { name: "Preview Dark" });
    (dark.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(onExpandImage).toHaveBeenCalledTimes(2));
    expect(onExpandImage.mock.calls[1]![0].images[0].name).toBe("after-zoom-dark.png");
  });

  it("does not load a picture again while the reply streams on", async () => {
    const view = await render(
      inThread(<MateBubble text={REPLY} threadId={THREAD} onExpandImage={vi.fn()} streaming />),
    );
    await expectAllReady(3);
    const loaded = requests.length;
    const grantsAsked = createLocalFilePreviewGrant.mock.calls.length;
    await view.rerender(
      inThread(
        <MateBubble
          text={`${REPLY} Ho messo le foto qui sotto.`}
          threadId={THREAD}
          onExpandImage={vi.fn()}
          streaming
        />,
      ),
    );
    await expect
      .element(page.getByText("Ho messo le foto qui sotto.", { exact: false }))
      .toBeVisible();
    await expectAllReady(3);
    expect(requests).toHaveLength(loaded);
    expect(createLocalFilePreviewGrant).toHaveBeenCalledTimes(grantsAsked);
  });

  it("gives back the reply's link for a picture that cannot load", async () => {
    await render(
      inThread(
        <MateBubble
          text="Ecco: [Mancante](/tmp/missing/shot.png) e [Dark](/tmp/mascot-eyes/after-zoom-dark.png)"
          threadId={THREAD}
          onExpandImage={vi.fn()}
        />,
      ),
    );
    await vi.waitFor(
      () =>
        expect(
          document.querySelector(".reply-image__fallback a, .reply-image__fallback button"),
        ).not.toBeNull(),
      { timeout: 5_000 },
    );
    const fallback = document.querySelector(".reply-image__fallback")!;
    expect(fallback.textContent).toContain("Mancante");
    // Its label is not shown twice.
    const label = fallback.parentElement!.querySelector(".reply-image__label")!;
    expect(getComputedStyle(label).display).toBe("none");
    await expect.element(page.getByRole("button", { name: "Preview Dark" })).toBeVisible();
  });

  it("keeps the original destination when an embedded remote picture fails", async () => {
    const source = `${window.location.origin}/missing-reply-image?name=a&copy;&limit=%3E`;
    const markdown = source.replaceAll("&", "&amp;");
    worker.use(http.get("*/missing-reply-image", () => new HttpResponse(null, { status: 404 })));
    await render(
      inThread(
        <MateBubble text={`![Chart](<${markdown}>)`} threadId={THREAD} onExpandImage={vi.fn()} />,
      ),
    );
    await expect.element(page.getByRole("link", { name: "Chart" })).toHaveAttribute("href", source);
  });

  it("loads an unnamed Remote attachment through the owner and expands the original", async () => {
    const full = "/api/remote/resource/host?reference=full";
    const thumbnail = "/api/remote/resource/host?reference=thumb";
    const onExpandImage = vi.fn();
    vi.mocked(isDesktopFrameResourceUrl).mockImplementation((source) => source === thumbnail);
    vi.mocked(fetchExecutionImageResourceUrl).mockImplementation(
      async () => new Response(png.slice(), { headers: { "Content-Type": "image/png" } }),
    );
    try {
      await render(
        inThread(
          <MateBubble
            text="The screenshot is attached."
            threadId={THREAD}
            onExpandImage={onExpandImage}
            attachments={[
              {
                type: "image",
                id: "remote-image",
                name: "shot.png",
                mimeType: "image/png",
                sizeBytes: png.length,
                previewUrl: full,
                thumbnailUrl: thumbnail,
              },
            ]}
          />,
        ),
      );
      await vi.waitFor(() => {
        const image = page.getByRole("img", { name: "shot.png" }).element() as HTMLImageElement;
        expect(image.naturalWidth).toBe(320);
      });
      expect(fetchExecutionImageResourceUrl).toHaveBeenCalledWith(
        thumbnail,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      await page.getByRole("button", { name: "Preview shot.png" }).click();
      expect(onExpandImage).toHaveBeenCalledWith({
        images: [{ src: full, name: "shot.png" }],
        index: 0,
      });
    } finally {
      vi.mocked(isDesktopFrameResourceUrl).mockReset();
      vi.mocked(fetchExecutionImageResourceUrl).mockReset();
    }
  });

  it("keeps the words as written where the thread cannot open images", async () => {
    await render(inThread(<MateBubble text={REPLY} threadId={THREAD} />));
    await expect.element(page.getByText("Prima")).toBeVisible();
    expect(document.querySelector(".reply-images")).toBeNull();
  });
});
