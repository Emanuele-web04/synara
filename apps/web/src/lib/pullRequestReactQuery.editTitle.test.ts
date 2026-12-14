import type { ProjectId } from "@synara/contracts";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import {
  githubInboxQueryKeys,
  pullRequestEditTitleMutationOptions,
  pullRequestQueryKeys,
} from "./pullRequestReactQuery";

const projectId = "project-a" as ProjectId;
const input = {
  projectId,
  repository: "acme/widgets",
  number: 42,
  title: "New title",
} as const;

async function runOnMutate(queryClient: QueryClient) {
  const options = pullRequestEditTitleMutationOptions(queryClient);
  if (!options.onMutate) throw new Error("Edit title onMutate hook is missing.");
  return (await Reflect.apply(options.onMutate, undefined, [input, undefined])) as {
    previousTitle: string | null;
  };
}

describe("pullRequestEditTitleMutationOptions", () => {
  it("shows the new title at once and restores the old one when GitHub refuses", async () => {
    const queryClient = new QueryClient();
    const detailKey = pullRequestQueryKeys.detail(input);
    queryClient.setQueryData(detailKey, { state: "open", title: "Old title" });

    const context = await runOnMutate(queryClient);
    expect(queryClient.getQueryData<{ title: string }>(detailKey)?.title).toBe("New title");

    const options = pullRequestEditTitleMutationOptions(queryClient);
    if (!options.onError) throw new Error("Edit title onError hook is missing.");
    Reflect.apply(options.onError, undefined, [new Error("refused"), input, context, undefined]);
    expect(queryClient.getQueryData<{ title: string }>(detailKey)?.title).toBe("Old title");
  });

  it("keeps a title that changed again while the rename was in flight", async () => {
    const queryClient = new QueryClient();
    const detailKey = pullRequestQueryKeys.detail(input);
    queryClient.setQueryData(detailKey, { state: "open", title: "Old title" });

    const context = await runOnMutate(queryClient);
    queryClient.setQueryData(detailKey, { state: "open", title: "Renamed elsewhere" });

    const options = pullRequestEditTitleMutationOptions(queryClient);
    if (!options.onError) throw new Error("Edit title onError hook is missing.");
    Reflect.apply(options.onError, undefined, [new Error("refused"), input, context, undefined]);
    expect(queryClient.getQueryData<{ title: string }>(detailKey)?.title).toBe("Renamed elsewhere");
  });

  it("invalidates the renamed detail and the lists holding its repository only", async () => {
    const queryClient = new QueryClient();
    const openListKey = githubInboxQueryKeys.list("open");
    const closedListKey = githubInboxQueryKeys.list("closed");
    const detailKey = pullRequestQueryKeys.detail(input);
    const otherDetailKey = pullRequestQueryKeys.detail({ ...input, number: 43 });
    const diffKey = pullRequestQueryKeys.diff(input);
    queryClient.setQueryData(openListKey, {
      items: [{ projectId, repository: "acme/widgets", number: 42, isPinned: false }],
    });
    queryClient.setQueryData(closedListKey, {
      items: [{ projectId, repository: "other/repository", number: 7, isPinned: false }],
    });
    queryClient.setQueryData(detailKey, { state: "open", title: "New title" });
    queryClient.setQueryData(otherDetailKey, { state: "open" });
    queryClient.setQueryData(diffKey, {});
    const options = pullRequestEditTitleMutationOptions(queryClient);
    if (!options.onSettled) throw new Error("Edit title onSettled hook is missing.");

    await Reflect.apply(options.onSettled, undefined, [{}, null, input, undefined, undefined]);

    expect(queryClient.getQueryState(openListKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(closedListKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(detailKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherDetailKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(diffKey)?.isInvalidated).toBe(false);
  });
});
