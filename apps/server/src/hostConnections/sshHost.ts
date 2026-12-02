import { hostname } from "node:os";
import { Effect, Path, Schema } from "effect";
import { EnvironmentId, LinkStartResponse } from "@synara/contracts";
import { version } from "../../package.json" with { type: "json" };
import {
  accountApiIssuer,
  readAccountFile,
  resolveEnvironmentId,
  withLockedAccountFile,
  writeAccountCredentials,
} from "../accountAuth";
import { createServerAccountClient } from "../accountHttp";
import { deriveServerPaths } from "../config";
import {
  generateAndPersistHostIdentity,
  mintHostLinkProof,
  readHostIdentity,
} from "../hostIdentity";
import {
  initializeRemoteTlsIdentity,
  remoteTlsIdentityPath,
} from "../remoteTransport/certificates";
import { requestLocalRemoteAccess } from "../remotePairing/cli";

const Scope = Schema.Struct({
  accountUrl: Schema.String,
  userId: Schema.String,
  organizationId: Schema.String,
});
export const SshHostInput = Schema.Struct({
  ...Scope.fields,
  challenge: Schema.optional(LinkStartResponse),
});
export type SshHostInput = typeof SshHostInput.Type;

export const SshHostDescriptor = Schema.Struct({
  environmentId: EnvironmentId,
  hostId: Schema.optional(Schema.String),
});

/** Machine-to-machine CLI over a verified SSH session. No user access token crosses SSH. */
export async function manageSshHost(
  baseDir: string,
  action: "describe" | "enroll" | "invite",
  input: SshHostInput,
): Promise<unknown> {
  if (process.platform !== "linux") throw new Error("SSH-managed hosts require Linux.");
  if (new URL(input.accountUrl).protocol !== "https:")
    throw new Error("SSH-managed hosts require an HTTPS account service.");
  const environmentId = EnvironmentId.makeUnsafe(await resolveEnvironmentId(baseDir));
  const paths = await Effect.runPromise(
    deriveServerPaths(baseDir, undefined).pipe(Effect.provide(Path.layer)),
  );
  if (action === "invite") {
    const stored = await readAccountFile(baseDir);
    checkScope(stored, input);
    const result = await requestLocalRemoteAccess(baseDir, { operation: "create-invitation" });
    if (result.kind !== "invitation") throw new Error("SSH host did not issue an invitation.");
    return result.bundle;
  }
  return withLockedAccountFile(baseDir, async () => {
    const stored = await readAccountFile(baseDir);
    checkScope(stored, input);
    const existing = stored?.hostId && (await readHostIdentity(paths.hostIdentityPath));
    if (existing) return { environmentId, hostId: stored.hostId };
    if (action === "describe") return { environmentId };
    const challenge = input.challenge;
    if (!challenge) throw new Error("Missing SSH host enrollment challenge.");
    const client = createServerAccountClient(input.accountUrl);
    const instance = await client.instance();
    const identity =
      (await readHostIdentity(paths.hostIdentityPath)) ??
      (await generateAndPersistHostIdentity(paths.hostIdentityPath));
    await initializeRemoteTlsIdentity(remoteTlsIdentityPath(paths.secretsDir), environmentId);
    const proof = await mintHostLinkProof({
      identity,
      apiIssuer: accountApiIssuer(input.accountUrl),
      environmentId,
      challengeId: challenge.challengeId,
      nonce: challenge.nonce,
      name: hostname(),
      platform: "linux",
      appVersion: version,
    });
    const { host } = await client.completeHostLink({ challengeId: challenge.challengeId, proof });
    if (
      host.ownerUserId !== input.userId ||
      host.environmentId !== environmentId ||
      host.kind !== "ssh-managed"
    )
      throw new Error("SSH host enrollment returned a different identity.");
    await writeAccountCredentials(baseDir, {
      accountUrl: input.accountUrl,
      userId: input.userId,
      organizationId: input.organizationId,
      workosClientId: instance.clientId,
      workosApiUrl: instance.workosApiUrl,
      hostId: host.id,
      hostOwnerUserId: host.ownerUserId,
      hostKeyGeneration: host.keyGeneration,
    });
    return { environmentId, hostId: host.id };
  });
}

function checkScope(stored: Awaited<ReturnType<typeof readAccountFile>>, input: SshHostInput) {
  if (
    stored &&
    (stored.accountUrl !== input.accountUrl ||
      stored.userId !== input.userId ||
      stored.organizationId !== input.organizationId ||
      stored.accessToken ||
      stored.refreshToken)
  )
    throw new Error("This SSH runtime belongs to a different account or installation.");
}
