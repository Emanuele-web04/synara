import { ProjectId } from "@synara/contracts";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { CurrentWsSessionRole } from "./wsConnectionSessions";
import {
  requireUsageAnalyticsAccess,
  requireWsOwnerSession,
  withHubPausePermission,
} from "./wsOwnerAuthorization";

it("derives Hub controls from the socket even when the same overview is reused", async () => {
  const overview = {
    projectId: ProjectId.makeUnsafe("hub"),
    configured: false,
    config: null,
    linkedProjectIds: [],
    goal: null,
    digest: null,
    blockers: [],
    recentOutcomes: [],
    coordinatorStatus: "unconfigured",
  } as const;
  const annotate = withHubPausePermission(overview);
  expect((await Effect.runPromise(annotate)).canPauseHub).toBe(false);
  const owner = await Effect.runPromise(
    annotate.pipe(Effect.provideService(CurrentWsSessionRole, "owner")),
  );
  expect(owner.canPauseHub).toBe(true);
  const client = await Effect.runPromise(
    withHubPausePermission(owner).pipe(Effect.provideService(CurrentWsSessionRole, "client")),
  );
  expect(client.canPauseHub).toBe(false);
  expect(overview).not.toHaveProperty("canPauseHub");
});

describe("owner-only read admission", () => {
  it("requires the connection owner role before calling a reader", async () => {
    const read = vi.fn(() => "history");
    const operation = requireWsOwnerSession.pipe(Effect.andThen(Effect.sync(read)));
    await expect(Effect.runPromise(operation)).rejects.toThrow("Owner authorization");
    await expect(
      Effect.runPromise(operation.pipe(Effect.provideService(CurrentWsSessionRole, "client"))),
    ).rejects.toThrow("Owner authorization");
    expect(read).not.toHaveBeenCalled();
    await expect(
      Effect.runPromise(operation.pipe(Effect.provideService(CurrentWsSessionRole, "owner"))),
    ).resolves.toBe("history");
    expect(read).toHaveBeenCalledOnce();
  });
});

it("keeps external provider session analytics owner-only", async () => {
  const check = (scope: "mac" | "synara" | undefined, role: "owner" | "client") =>
    Effect.runPromise(
      requireUsageAnalyticsAccess(scope).pipe(Effect.provideService(CurrentWsSessionRole, role)),
    );

  await expect(check("mac", "client")).rejects.toThrow("Owner authorization");
  await expect(check("mac", "owner")).resolves.toBeUndefined();
  await expect(check("synara", "client")).resolves.toBeUndefined();
  await expect(check(undefined, "client")).resolves.toBeUndefined();
});
