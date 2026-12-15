import { WS_METHODS, WsRpcError } from "@synara/contracts";
import { Effect } from "effect";

import { toAccountWsRpcError, toSensitiveWsRpcError } from "./accountRpcErrors";
import type { AccountSession } from "./accountSession";
import type { OpenError } from "./open";
import { observeAccountBillingStatus } from "./proEntitlementRegistry";
import { requireOwnerRole } from "./wsOwnerOnly";

export interface AccountRpcHandlerDeps {
  readonly accountSession: AccountSession;
  readonly openBrowser: (url: string) => Effect.Effect<void, OpenError>;
}

const ownerAccountRpc = <A, E, R>(make: () => Effect.Effect<A, E, R>, fallbackMessage: string) =>
  requireOwnerRole.pipe(
    Effect.flatMap(() =>
      make().pipe(Effect.mapError((cause) => toAccountWsRpcError(cause, fallbackMessage))),
    ),
  );

/** Drop the upstream cause; a fetch error can quote the secret-bearing request and would reach the client and logs. */
const ownerSensitiveAccountRpc = <A, E, R>(
  make: () => Effect.Effect<A, E, R>,
  fallbackMessage: string,
) =>
  requireOwnerRole.pipe(
    Effect.flatMap(() =>
      make().pipe(Effect.mapError((cause) => toSensitiveWsRpcError(cause, fallbackMessage))),
    ),
  );

export function makeAccountRpcHandlers({ accountSession, openBrowser }: AccountRpcHandlerDeps) {
  return {
    [WS_METHODS.accountStatus]: () =>
      ownerSensitiveAccountRpc(
        () => Effect.tryPromise(() => accountSession.status()),
        "Failed to read the account session",
      ),
    [WS_METHODS.accountRecordOpening]: () =>
      ownerSensitiveAccountRpc(
        () => Effect.tryPromise(() => accountSession.recordOpening()),
        "Could not report an app opening",
      ),
    [WS_METHODS.accountBillingStatus]: () =>
      ownerSensitiveAccountRpc(
        () =>
          Effect.tryPromise(() => accountSession.billingStatus()).pipe(
            Effect.tap((status) => Effect.sync(() => observeAccountBillingStatus(status))),
          ),
        "Could not load the subscription",
      ),
    [WS_METHODS.accountBillingCheckout]: (
      input: Parameters<AccountSession["billingCheckout"]>[0],
    ) =>
      ownerSensitiveAccountRpc(
        () => Effect.tryPromise(() => accountSession.billingCheckout(input)),
        "Could not open the test checkout",
      ),
    [WS_METHODS.accountBillingPortal]: () =>
      ownerSensitiveAccountRpc(
        () => Effect.tryPromise(() => accountSession.billingPortal()),
        "Could not open subscription settings",
      ),
    [WS_METHODS.accountSendOtp]: (input: Parameters<AccountSession["sendOtp"]>[0]) =>
      ownerSensitiveAccountRpc(
        () => Effect.tryPromise(() => accountSession.sendOtp(input)),
        "Could not send the code. Try again in a minute.",
      ),
    // The payload carries the emailed code — a credential — so it goes
    // through the sensitive mapping rather than the ordinary one: the
    // failure is reduced to a message and the cause is dropped, so no
    // object graph derived from the request can reach the wire or a log.
    [WS_METHODS.accountAuthenticateOtp]: (
      input: Parameters<AccountSession["authenticateOtp"]>[0],
    ) =>
      ownerSensitiveAccountRpc(
        () => Effect.tryPromise(() => accountSession.authenticateOtp(input)),
        "Could not sign in. Check the code and try again.",
      ),
    [WS_METHODS.accountBeginSso]: (input: Parameters<AccountSession["beginSso"]>[0]) =>
      ownerAccountRpc(
        () => Effect.tryPromise(() => accountSession.beginSso(input)),
        "Failed to start sign-in",
      ),
    // No timeout of its own: the loopback listener's deadline bounds it, and credentials persist before this answers.
    [WS_METHODS.accountCompleteSso]: (input: Parameters<AccountSession["completeSso"]>[0]) =>
      ownerAccountRpc(
        () => Effect.tryPromise(() => accountSession.completeSso(input)),
        "Failed to finish signing in",
      ),
    [WS_METHODS.accountCancelSso]: (input: Parameters<AccountSession["cancelSso"]>[0]) =>
      ownerAccountRpc(
        () => Effect.tryPromise(() => accountSession.cancelSso(input)),
        "Failed to cancel the sign-in",
      ),
    [WS_METHODS.accountUsageSummary]: (input: Parameters<AccountSession["usageSummary"]>[0]) =>
      ownerAccountRpc(
        () => Effect.tryPromise(() => accountSession.usageSummary(input)),
        "Failed to load account usage",
      ),
    [WS_METHODS.accountSaveInboxRecap]: (input: Parameters<AccountSession["saveInboxRecap"]>[0]) =>
      ownerSensitiveAccountRpc(
        () => Effect.tryPromise(() => accountSession.saveInboxRecap(input)),
        "Failed to save the private recap",
      ),
    [WS_METHODS.accountListInboxRecaps]: (
      input: Parameters<AccountSession["listInboxRecaps"]>[0],
    ) =>
      ownerSensitiveAccountRpc(
        () => Effect.tryPromise(() => accountSession.listInboxRecaps(input)),
        "Failed to load saved recaps",
      ),
    [WS_METHODS.accountDeleteInboxRecap]: (
      input: Parameters<AccountSession["deleteInboxRecap"]>[0],
    ) =>
      ownerSensitiveAccountRpc(
        () => Effect.tryPromise(() => accountSession.deleteInboxRecap(input)),
        "Failed to delete the saved recap",
      ),
    [WS_METHODS.accountUpdateProfile]: (input: Parameters<AccountSession["updateProfile"]>[0]) =>
      ownerAccountRpc(
        () => Effect.tryPromise(() => accountSession.updateProfile(input)),
        "Failed to save your profile",
      ),
    [WS_METHODS.accountUploadAvatar]: (input: Parameters<AccountSession["uploadAvatar"]>[0]) =>
      ownerAccountRpc(
        () => Effect.tryPromise(() => accountSession.uploadAvatar(input)),
        "Failed to upload your avatar",
      ),
    [WS_METHODS.accountDeleteAvatar]: () =>
      ownerAccountRpc(
        () => Effect.tryPromise(() => accountSession.deleteAvatar()),
        "Failed to remove your avatar",
      ),
    [WS_METHODS.accountDelete]: (input: Parameters<AccountSession["deleteAccount"]>[0]) =>
      ownerAccountRpc(
        () => Effect.tryPromise(() => accountSession.deleteAccount(input)),
        "Could not confirm account deletion",
      ),
    [WS_METHODS.accountSignOut]: () =>
      ownerAccountRpc(
        () => Effect.tryPromise(() => accountSession.signOut()),
        "Failed to sign out",
      ),
    [WS_METHODS.accountOpenVerificationUrl]: (input: { readonly url: string }) =>
      ownerAccountRpc(
        () =>
          Effect.gen(function* () {
            // Only an authorize URL this server issued from an SSO attempt; otherwise anyone reaching the WebSocket could open arbitrary URLs.
            const allowed = yield* Effect.promise(() =>
              accountSession.isVerificationUrlAllowed(input.url),
            );
            if (!allowed) {
              return yield* Effect.fail(
                new WsRpcError({
                  message: "That link is not a sign-in verification URL from this server.",
                }),
              );
            }
            yield* openBrowser(input.url);
          }),
        "Failed to open the sign-in page",
      ),
  };
}
