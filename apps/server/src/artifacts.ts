import { createHash, randomUUID } from "node:crypto";
import {
  ArtifactSource,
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

let lastScope: { owner: string | null; access: ServerArtifactAccess } | undefined;
export function artifactAccess(): ServerArtifactAccess {
  const owner = artifactOwner();
  const access = owner && currentProEntitlement().pro ? "granted" : "locked";
  if (!lastScope || lastScope.owner !== owner || lastScope.access.access !== access) {
    lastScope = { owner, access: { access, scope: randomUUID() } };
  }
  return lastScope.access;
}

export function requireArtifactOwner(expected?: string): string {
  const owner = artifactOwner();
  if (!owner || (expected && owner !== expected) || !currentProEntitlement().pro) {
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
) {
  const stored = await readInlineVisual({
    attachmentsDir,
    threadId,
    visualId: revision,
    artifactOwner: owner,
  });
  requireArtifactOwner(owner);
  if (!stored) throw new Error("Artifact revision unavailable.");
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
): Promise<ArtifactResult> {
  const identity = currentAccountIdentity();
  if (!identity) throw new WsRpcError({ message: ARTIFACT_PRO_MESSAGE, code: "PRO_REQUIRED" });
  const { artifactId, action } = input;
  if (action === "status" || action === "revoke") {
    return account.artifactShare({ action, artifactId }, identity);
  }
  const owner = requireArtifactOwner();
  const draft = await readArtifact(
    attachmentsDir,
    input.threadId,
    artifactId,
    input.revision,
    owner,
  );
  const { renderArtifact } = await import("./artifactRenderer");
  const html = await renderArtifact(draft);
  requireArtifactOwner(owner);
  if (action === "preview") return { html };
  return account.artifactShare(
    { action, artifactId, snapshot: { html, title: draft.title, revision: input.revision } },
    identity,
  );
}
