import { assertDevIdentityAllowed } from "../config";
import { startFakeWorkos } from "../testing/fakeWorkos";
import type { AccountIdentityVerifier, EnvironmentGrantIssuer } from "./interfaces";
import { createWorkosIdentityProvider } from "./workos";

/**
 * Builds the dev provider. Re-checks the safety gate on its own (not only in
 * config loading) so a hand-built config cannot reach it in production or on
 * a machine holding a real identity-provider secret.
 */
export async function createDevIdentityProvider(): Promise<{
  verifier: AccountIdentityVerifier;
  grants: EnvironmentGrantIssuer;
  close(): Promise<void>;
}> {
  assertDevIdentityAllowed(process.env);

  const fake = await startFakeWorkos({
    // DELIBERATE, GATED EXCEPTION to the no-leak rules: the emailed one-time
    // code goes to stdout, because there is no email here and the operator at
    // this terminal IS the intended recipient. The gate above is what makes
    // this printable — the dev provider cannot start anywhere a real user's
    // code could end up in a production log.
    onMagicAuth(email, code) {
      console.log(`[dev-identity] OTP for ${email}: ${code}`);
    },
    autoApproveAuthorizeAs: "dev-user@example.com",
  });

  const { verifier, grants } = createWorkosIdentityProvider({
    identityProvider: "workos",
    // The db and server wiring never read these three through the provider;
    // they exist because the adapter's config shape requires them.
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
