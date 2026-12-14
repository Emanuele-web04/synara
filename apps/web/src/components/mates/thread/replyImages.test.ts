import { describe, expect, it } from "vitest";

import type { ChatAttachment } from "~/types";

import { splitReplyImages } from "./replyImages";

const labels = (text: string, attachments?: ChatAttachment[]) =>
  splitReplyImages(text, attachments).images.map((image) => [image.label, image.kind, image.src]);

describe("splitReplyImages", () => {
  it("takes image links out of the words with the separators between them", () => {
    const reply =
      "Gli occhi ora seguono la curvatura. [Prima](/tmp/mascot-eyes/before-zoom-light.png) · " +
      "[Dopo](/tmp/mascot-eyes/after-zoom-light.png) · [Dark](/tmp/mascot-eyes/after-zoom-dark.png) " +
      "Test superati in Chromium.";
    const split = splitReplyImages(reply);
    expect(split.text).toBe("Gli occhi ora seguono la curvatura. Test superati in Chromium.");
    expect(split.images.map((image) => [image.label, image.kind, image.src])).toEqual([
      ["Prima", "local", "/tmp/mascot-eyes/before-zoom-light.png"],
      ["Dopo", "local", "/tmp/mascot-eyes/after-zoom-light.png"],
      ["Dark", "local", "/tmp/mascot-eyes/after-zoom-dark.png"],
    ]);
  });

  it("keeps a reply without pictures exactly as written", () => {
    const reply = "See [the docs](https://example.com/guide) and `![x](a.png)`.\n\n- one\n- two";
    expect(splitReplyImages(reply)).toEqual({ text: reply, images: [] });
  });

  it("takes Markdown images, local and remote, and keeps other links", () => {
    const split = splitReplyImages(
      "Done, see [PR](https://github.com/o/r/pull/1).\n\n![Light](./shots/light.png)\n" +
        "![Remote](https://cdn.example.com/shot) and [logo](https://example.com/logo.png)",
    );
    expect(split.text).toBe(
      "Done, see [PR](https://github.com/o/r/pull/1).\n\nand [logo](https://example.com/logo.png)",
    );
    expect(split.images.map((image) => [image.label, image.kind])).toEqual([
      ["Light", "local"],
      ["Remote", "remote"],
    ]);
  });

  it("drops list items and lines left empty, and blank lines doubled by them", () => {
    const split = splitReplyImages(
      "Screens:\n\n- [Before](/tmp/a.png)\n- [After](/tmp/b.jpg)\n\nAll good.",
    );
    expect(split.text).toBe("Screens:\n\nAll good.");
    expect(split.images).toHaveLength(2);
  });

  it("leaves code, tables, linked images and unsafe or video sources as written", () => {
    const reply = [
      "```md",
      "![inside](/tmp/fence.png)",
      "```",
      "| shot |",
      "| [cell](/tmp/cell.png) |",
      "[![thumb](/tmp/t.png)](https://example.com)",
      "![clip](/tmp/clip.mp4) ![bad](javascript:alert(1))",
    ].join("\n");
    expect(splitReplyImages(reply)).toEqual({ text: reply, images: [] });
  });

  it("preserves indented and quoted code examples while extracting actual pictures", () => {
    const code = [
      "    ![Indented](/tmp/indented.png)",
      "",
      "> ```md",
      "> ![Quoted](/tmp/quoted.png)",
      "> ```",
      "",
      "- A list item",
      "",
      "  ~~~md",
      "  ![Nested](/tmp/nested.png)",
      "  ~~~",
    ].join("\n");
    const split = splitReplyImages(`${code}\n\n![Actual](/tmp/actual.png)`);
    expect(split.text).toBe(code);
    expect(split.images.map((image) => image.src)).toEqual(["/tmp/actual.png"]);
  });

  it("leaves a fenced example beginning on a list item inside the reply", () => {
    const code = ["- ```md", "  ![Example](/tmp/example.png)", "  ```"].join("\n");
    const split = splitReplyImages(`${code}\n\n![Actual](/tmp/actual.png)`);
    expect(split.text).toBe(code);
    expect(split.images.map((image) => image.src)).toEqual(["/tmp/actual.png"]);
  });

  it("keeps a table image when the remaining columns are implicit", () => {
    const table = ["Before | After", "--- | ---", "![Cell](/tmp/cell.png)"].join("\n");
    const split = splitReplyImages(`${table}\n\n![Summary](/tmp/summary.png)`);
    expect(split.text).toBe(table);
    expect(split.images.map((image) => image.src)).toEqual(["/tmp/summary.png"]);
  });

  it("does not let a 4-space indented fence swallow later images", () => {
    const reply = "    ```md\n    ![Indented](/tmp/indented.png)\n\n![After](/tmp/after.png)";
    const split = splitReplyImages(reply);
    expect(split.text).toBe("    ```md\n    ![Indented](/tmp/indented.png)");
    expect(split.images.map((image) => image.src)).toEqual(["/tmp/after.png"]);
  });

  it("keeps distinct encoded remote URLs while deduplicating repeated ones", () => {
    const escaped = "https://example.test/image?name=a%26b";
    const delimiter = "https://example.test/image?name=a&b";
    const split = splitReplyImages(`![One](${escaped}) ![Two](${delimiter}) ![Repeat](${escaped})`);
    expect(split.images.map((image) => image.src)).toEqual([escaped, delimiter]);
  });

  it("leaves image cells in a GFM table without leading pipes", () => {
    const table = [
      "Before | After",
      "--- | ---",
      "![Before](/tmp/before.png) | ![After](/tmp/after.png)",
    ].join("\n");
    const split = splitReplyImages(`${table}\n\n![Summary](/tmp/summary.png)`);
    expect(split.text).toBe(table);
    expect(split.images.map((image) => image.src)).toEqual(["/tmp/summary.png"]);
  });

  it("decodes Markdown entities in image destinations without decoding URL escapes", () => {
    const split = splitReplyImages("![Chart](https://example.test/chart?name=a%26b&amp;size=2)");
    expect(split.images[0]?.src).toBe("https://example.test/chart?name=a%26b&size=2");
  });

  it("shows each picture once under its first label, and names unlabeled ones by file", () => {
    const split = splitReplyImages(
      '[First](/tmp/same.png), ![](/tmp/same.png) and ![](</tmp/with space.png> "t")',
    );
    expect(split.text).toBe("and");
    expect(split.images.map((image) => image.label)).toEqual(["First", "with space.png"]);
  });

  it("keeps punctuation tidy around a removed picture", () => {
    expect(splitReplyImages("Here (see [shot](/tmp/s.png)) it is.").text).toBe("Here (see) it is.");
    expect(splitReplyImages("Result: [shot](/tmp/s.png).").text).toBe("Result:");
  });

  it("uses the reply's attachments for written paths and adds the unnamed ones", () => {
    const attachments: ChatAttachment[] = [
      {
        type: "image",
        id: "att-1",
        name: "generated.png",
        mimeType: "image/png",
        sizeBytes: 10,
        sourcePath: "/out/generated.png",
        previewUrl: "/attachments/att-1",
      },
      {
        type: "image",
        id: "att-2",
        name: "extra.png",
        mimeType: "image/png",
        sizeBytes: 10,
        previewUrl: "/attachments/att-2",
        thumbnailUrl: "/attachments/att-2/thumb",
      },
      { type: "file", id: "f", name: "notes.txt", mimeType: "text/plain", sizeBytes: 1 },
    ];
    const split = splitReplyImages("Made it: ![Logo](/out/generated.png)", attachments);
    expect(split.text).toBe("Made it:");
    expect(split.images).toEqual([
      {
        key: "attachment:att-1",
        src: "/out/generated.png",
        label: "Logo",
        kind: "local",
        attachmentId: "att-1",
      },
      {
        key: "attachment:att-2",
        src: "/attachments/att-2",
        label: "extra.png",
        kind: "attachment",
        thumbnailSrc: "/attachments/att-2/thumb",
      },
    ]);
    expect(labels("No words about it", attachments.slice(1))).toEqual([
      ["extra.png", "attachment", "/attachments/att-2"],
    ]);
  });

  it("keeps an unfinished streamed link as text until it closes, with a stable key", () => {
    const partial = splitReplyImages("Look [Prima](/tmp/mascot-eyes/bef");
    expect(partial.images).toEqual([]);
    const done = splitReplyImages("Look [Prima](/tmp/mascot-eyes/before.png) then");
    const more = splitReplyImages("Look [Prima](/tmp/mascot-eyes/before.png) then more words");
    expect(done.images[0]!.key).toBe(more.images[0]!.key);
    expect(more.text).toBe("Look then more words");
  });
});
