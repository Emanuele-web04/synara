import { ThreadId } from "@synara/contracts";
import { describe, expect, it, vi } from "vitest";
import { configure, renderHook } from "vitest-browser-react/pure";

import type { ComposerImageAttachment } from "../composerDraftStore";
import {
  prepareComposerImageAttachmentsFromFiles,
  type ComposerImageBuildResult,
} from "../lib/composerSend";
import { useComposerImageIntake } from "./useComposerImageIntake";

vi.mock("../lib/composerSend", { spy: true });

describe("composer image intake lifecycle", () => {
  it("accepts clipboard images after the StrictMode mount cleanup", async () => {
    const images: ComposerImageAttachment[] = [];
    const errors: Array<string | null> = [];
    configure({ reactStrictMode: true });
    const hook = await renderHook(() =>
      useComposerImageIntake({
        threadId: ThreadId.makeUnsafe("hub-coordinator"),
        existingAttachmentCount: () => images.length,
        commitImages: (prepared) => {
          images.push(...prepared);
          return prepared.length;
        },
        onError: (error) => errors.push(error),
      }),
    );
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 2;
      canvas.height = 2;
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("PNG encode failed"))));
      });
      const file = new File([blob], "clipboard.png", { type: "image/png" });
      hook.result.current.addImages([file]);
      await hook.result.current.waitForPending();

      expect(images.map((image) => image.name)).toEqual(["clipboard.png"]);
      expect(images[0]?.file).toBe(file);
      expect(errors).toEqual([null]);
      expect(hook.result.current.pendingImageCount).toBe(0);
    } finally {
      await hook.unmount();
      configure({ reactStrictMode: false });
      for (const image of images) URL.revokeObjectURL(image.previewUrl);
    }
  });

  it("drops a thread's unfinished images when the composer moves to another thread", async () => {
    let finishPreparation: (result: ComposerImageBuildResult) => void = () => {};
    vi.mocked(prepareComposerImageAttachmentsFromFiles).mockImplementationOnce(
      () => new Promise((resolve) => (finishPreparation = resolve)),
    );
    const commitImages = vi.fn((images: ComposerImageAttachment[]) => images.length);
    const existingAttachmentCount = () => 0;
    const onError = vi.fn();
    const hook = await renderHook(
      (props?: { threadId: string }) =>
        useComposerImageIntake({
          threadId: ThreadId.makeUnsafe(props?.threadId ?? "thread-a"),
          existingAttachmentCount,
          commitImages,
          onError,
        }),
      { initialProps: { threadId: "thread-a" } },
    );
    try {
      const file = new File(["image"], "slow.png", { type: "image/png" });
      hook.result.current.addImages([file]);
      await expect.poll(() => hook.result.current.pendingImageCount).toBe(1);
      const threadAPending = hook.result.current.waitForPending();

      await hook.rerender({ threadId: "thread-b" });
      expect(hook.result.current.pendingImageCount).toBe(0);

      finishPreparation({
        images: [
          {
            type: "image",
            id: "slow",
            name: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
            previewUrl: "blob:slow",
            file,
          },
        ],
        error: null,
      });
      expect(await threadAPending).toBe(false);
      expect(commitImages).not.toHaveBeenCalled();
    } finally {
      await hook.unmount();
    }
  });
});
