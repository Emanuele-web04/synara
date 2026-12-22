import { assertDevIdentityAllowed } from "../config";
import { startFakeWorkos } from "../testing/fakeWorkos";
import type { AccountIdentityVerifier, EnvironmentGrantIssuer } from "./interfaces";
import { createWorkosIdentityProvider } from "./workos";

export async function createDevIdentityProvider(): Promise<{
  verifier: AccountIdentityVerifier;
  grants: EnvironmentGrantIssuer;
  close(): Promise<void>;
}> {
  assertDevIdentityAllowed(process.env);

  const fake = await startFakeWorkos({
    // Deliberate exception to the no-leak rules: the operator at this terminal is the recipient.
    // The gate above keeps the printed code out of production.
    onMagicAuth(email, code) {
      console.log(`[dev-identity] OTP for ${email}: ${code}`);
    },
    autoApproveAuthorizeAs: "dev-user@example.com",
  });

  const { verifier, grants } = createWorkosIdentityProvider({
    identityProvider: "workos",
    databaseUrl: "unused://dev-identity",
    baseUrl: "http://localhost",
    apiPublicUrl: "http://localhost/api/v1",
    apiSigningKey: Buffer.alloc(32, 1).toString("base64url"),
    port: 0,
    trustedProxyHops: 0,
    workosApiKey: fake.apiKey,
    workosClientId: fake.clientId,
    workosApiUrl: fake.origin,
  });

  return {
    verifier,
    grants,
    close: () => fake.close(),
  };
}
