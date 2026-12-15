import { expect, it } from "vitest";
import { DownloadTracker } from "./downloads.ts";

it("keeps reporting after eviction and never discloses a path, URL or another tab's download", () => {
  const downloads = new DownloadTracker();
  for (let n = 0; n < 25; n++) downloads.record(1, "Page.downloadWillBegin", { guid: String(n) });
  const ticket = downloads.begin();
  downloads.record(2, "Page.downloadWillBegin", { guid: "private" });
  downloads.record(1, "Page.downloadWillBegin", {
    guid: "new",
    suggestedFilename: "a.csv",
    url: "secret",
  });
  expect(downloads.pending(1, ticket)).toBe(true);
  downloads.record(1, "Page.downloadProgress", {
    guid: "new",
    receivedBytes: 20,
    state: "completed",
    filePath: "private",
  });
  expect(downloads.since(1, ticket)).toEqual([{ name: "a.csv", bytes: 20, state: "completed" }]);
  downloads.forget(1);
  expect(downloads.since(1, 0)).toEqual([]);
});
