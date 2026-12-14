import { createHash, randomUUID } from "node:crypto";
import {
  ArtifactSource,
  INLINE_VISUAL_ACTIVITY_KIND,
  InlineVisualActivityPayload,
  type OrchestrationThreadActivity,
  type ArtifactRequest,
  type ArtifactResult,
  type ServerArtifactAccess,
  WsRpcError,
} from "@synara/contracts";
import { Schema } from "effect";
import type { AccountSession } from "./accountSession";
import { readInlineVisual } from "./inlineVisualStore";
import { currentAccountIdentity, currentProEntitlement } from "./proEntitlementRegistry";

export const ARTIFACT_PRO_MESSAGE = "Synara Artifacts requires Synara Alto.";

export function artifactOwner() {
  const identity = currentAccountIdentity();
  if (!identity) return null;
  const { apiIssuer, userId, organizationId } = identity;
  return createHash("sha256")
    .update(JSON.stringify([apiIssuer, userId, organizationId]))
    .digest("hex");
}

const isVisualActivityPayload = Schema.is(InlineVisualActivityPayload);

export function artifactOwnerScope(owner: string): string {
  return createHash("sha256").update(`artifact-activity:${owner}`).digest("hex");
}

export function ownedArtifactActivity(activity: OrchestrationThreadActivity, ownerScope: string) {
  const { payload } = activity;
  return activity.kind === INLINE_VISUAL_ACTIVITY_KIND &&
    isVisualActivityPayload(payload) &&
    payload.format === "artifact" &&
    payload.artifactOwnerScope === ownerScope
    ? payload
    : undefined;
}

let lastScope: { owner: string | null; access: ServerArtifactAccess } | undefined;
export function artifactAccess(): ServerArtifactAccess {
  const owner = artifactOwner();
  const access = owner && currentProEntitlement().pro ? "granted" : "locked";
  if (!lastScope || lastScope.owner !== owner || lastScope.access.access !== access) {
    lastScope = {
      owner,
      access: {
        access,
        signedIn: !!owner,
        scope: randomUUID(),
        ...(owner ? { ownerScope: artifactOwnerScope(owner) } : {}),
      },
    };
  }
  return lastScope.access;
}

export function requireArtifactOwner(expected?: string, allowLocalCopy = false): string {
  const owner = artifactOwner();
  if (
    !owner ||
    (expected && owner !== expected) ||
    (!allowLocalCopy && !currentProEntitlement().pro)
  ) {
    throw new WsRpcError({ message: ARTIFACT_PRO_MESSAGE, code: "PRO_REQUIRED", retryable: false });
  }
  return owner;
}

export async function readArtifact(
  attachmentsDir: string,
  threadId: string,
  artifactId: string,
  revision: string,
  owner: string,
  expectedSha256: string,
  allowLocalCopy = false,
) {
  const stored = await readInlineVisual({
    attachmentsDir,
    threadId,
    visualId: revision,
    artifactOwner: owner,
  });
  requireArtifactOwner(owner, allowLocalCopy);
  if (!stored || createHash("sha256").update(stored).digest("hex") !== expectedSha256)
    throw new Error("Artifact revision unavailable.");
  const draft: unknown = JSON.parse(stored);
  if (!Schema.is(ArtifactSource)(draft) || draft.artifactId !== artifactId)
    throw new Error("Invalid artifact revision.");
  return draft;
}

// A share request identifies the precise revision the user saw. The renderer
// never supplies a document, file path, owner, or publication destination.
export async function handleArtifactRequest(
  input: ArtifactRequest,
  attachmentsDir: string,
  account: Pick<AccountSession, "artifactShare">,
  activities: () => Promise<readonly OrchestrationThreadActivity[]>,
): Promise<ArtifactResult> {
  const identity = currentAccountIdentity();
  if (!identity) throw new WsRpcError({ message: ARTIFACT_PRO_MESSAGE, code: "PRO_REQUIRED" });
  const { artifactId, action } = input;
  if (action === "status" || action === "revoke") {
    return account.artifactShare({ action, artifactId }, identity);
  }
  if (action === "convert") throw new Error("Conversion requires a local website.");
  // Signed-in creators retain a local copy after expiry. This path cannot publish.
  const localCopy = action === "export";
  const owner = requireArtifactOwner(undefined, localCopy);
  const ownerScope = artifactOwnerScope(owner);
  const recorded = (await activities())
    .map((activity) => ownedArtifactActivity(activity, ownerScope))
    .find(
      (activity) => activity?.artifactId === artifactId && activity.visualId === input.revision,
    );
  if (!recorded) throw new Error("Artifact revision unavailable.");
  const draft = await readArtifact(
    attachmentsDir,
    input.threadId,
    artifactId,
    input.revision,
    owner,
    recorded.sha256,
    localCopy,
  );
  const { renderArtifact } = await import("./artifactRenderer");
  const html = await renderArtifact(draft);
  requireArtifactOwner(owner, localCopy);
  if (action === "preview" || action === "export") return { html, title: draft.title };
  if (action !== "publish" || input.expectedPublicationUrl === undefined)
    throw new Error("Missing publication state.");
  return account.artifactShare(
    {
      action,
      artifactId,
      snapshot: {
        html,
        title: draft.title,
        revision: input.revision,
        expectedPublicationUrl: input.expectedPublicationUrl,
      },
    },
    identity,
  );
}
