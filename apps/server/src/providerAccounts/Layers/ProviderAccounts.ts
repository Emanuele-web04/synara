import "../claudeAppLaunch";

import {
  ProviderAccountsSnapshot,
  SupportedAccountProvider,
  type ProviderAccountRecord,
  type ProviderAccountView,
  type ServerSettings,
} from "@synara/contracts";
import { authCapabilities } from "@synara/shared/providerAccounts/capabilities";
import { resolveAccountRoot } from "@synara/shared/providerAccounts/accountPaths";
import { resolveProviderInstance } from "@synara/shared/providerInstances";
import { Effect, Layer, Option, Schema } from "effect";

import { ProviderSessionDirectory } from "../../provider/Services/ProviderSessionDirectory";
import { readAccountBindingFromRuntimePayload } from "../../provider/accountBindingPayload";
import { ServerSettingsService } from "../../serverSettings";
import { makeAccountConnect } from "../accountConnect";
import { makeAccountResolver } from "../accountResolver";
import { makeAppLaunch } from "../appLaunch";
import { makeAccountStorage } from "../accountStorage";
import { makeCliIntegration } from "../cliIntegration";
import { makeDoctorReport } from "../doctorReport";
import {
  ProviderAccounts,
  ProviderAccountsError,
  type ProviderAccountsShape,
} from "../Services/ProviderAccounts";

const SUPPORTED_PROVIDERS = SupportedAccountProvider.literals;

// Stable placeholder timestamp for the synthesized native account 0 view.
const NATIVE_ACCOUNT_CREATED_AT = "1970-01-01T00:00:00.000Z";

const toView = (record: ProviderAccountRecord): ProviderAccountView => ({
  provider: record.provider,
  ordinal: record.ordinal,
  createdAt: record.createdAt,
  ...(record.identity !== undefined
    ? {
        identity: {
          ...(record.identity.hint !== undefined ? { hint: record.identity.hint } : {}),
          ...(record.identity.plan !== undefined ? { plan: record.identity.plan } : {}),
        },
      }
    : {}),
  ...(record.agent !== undefined
    ? {
        agent: {
          generation: record.agent.generation,
          state: record.agent.state,
          authMethod: record.agent.authMethod,
        },
      }
    : {}),
  ...(record.app !== undefined
    ? {
        app: {
          generation: record.app.generation,
          state: record.app.state,
          supportLevel: record.app.supportLevel,
          ...(record.app.lastVerifiedAppVersion !== undefined
            ? { lastVerifiedAppVersion: record.app.lastVerifiedAppVersion }
            : {}),
          ...(record.app.lastVerifiedAt !== undefined
            ? { lastVerifiedAt: record.app.lastVerifiedAt }
            : {}),
        },
      }
    : {}),
});

export const makeProviderAccounts = Effect.gen(function* () {
  const directory = yield* ProviderSessionDirectory;
  const serverSettings = yield* ServerSettingsService;
  const storage = makeAccountStorage({
    root: resolveAccountRoot({ env: process.env }),
  });
  const connect = makeAccountConnect({ storage, activateFirstAccount: false });
  const resolver = makeAccountResolver({ storage });
  const appLaunch = makeAppLaunch({ storage, resolver });
  const cliIntegration = makeCliIntegration({ root: storage.root });
  const doctor = makeDoctorReport({ storage, cliIntegration });

  yield* storage.ensureRoot.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("providerAccounts.account_root_init_failed", { cause }),
    ),
  );

  // Startup recovery: pending login directories left behind by a previous
  // process are surfaced as failed operations, then removed.
  yield* connect.recoverInterruptedOperations.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("providerAccounts.pending_cleanup_failed", { cause }),
    ),
  );

  const fail = (operation: string) => (cause: unknown) =>
    new ProviderAccountsError({
      operation,
      detail:
        typeof cause === "object" && cause !== null && "detail" in cause
          ? String((cause as { detail: unknown }).detail)
          : "Provider account operation failed.",
      cause,
    });

  const routeForSlot = (
    settings: ServerSettings,
    provider: SupportedAccountProvider,
    ordinal: number,
    createdAt: string | undefined,
  ) => {
    if (ordinal === 0) return resolveProviderInstance(settings, { instanceId: provider });
    const matches = Object.entries(settings.providerInstances).filter(
      ([, instance]) =>
        instance.driver === provider &&
        instance.managedAccount?.ordinal === ordinal &&
        instance.managedAccount.createdAt === createdAt,
    );
    if (matches.length !== 1) return null;
    return resolveProviderInstance(settings, { instanceId: matches[0]![0] });
  };

  // Account storage owns visibility and credential state. Project only the
  // non-secret route while the provider lock keeps these records current.
  const readProviderAccounts = (provider: SupportedAccountProvider) =>
    storage.withProviderLock(
      provider,
      Effect.gen(function* () {
        const records = yield* storage.listAccounts(provider);
        const views = yield* Effect.forEach(records, (record) =>
          storage
            .isAccountHidden(provider, record.ordinal)
            .pipe(Effect.map((hidden) => ({ record, hidden }))),
        );
        const settings = yield* serverSettings.syncManagedProviderSlots(
          provider,
          views.map(({ record, hidden }) => ({
            ordinal: record.ordinal,
            createdAt: record.createdAt,
            connected: record.agent?.state === "connected",
            hidden,
          })),
        );
        return { settings, views };
      }),
    );

  // Load durable settings before backfilling old account records. The start
  // operation is idempotent with other server layers.
  yield* serverSettings.start.pipe(Effect.mapError(fail("providerAccounts.startSettings")));
  yield* Effect.forEach(SUPPORTED_PROVIDERS, readProviderAccounts, { discard: true }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("providerAccounts.route_recovery_failed", { cause }),
    ),
  );

  // The native account 0 is not stored on disk, but it is always a valid
  // selection: synthesize a permanent view so every selector can offer it.
  const nativeAccountView = (provider: SupportedAccountProvider): ProviderAccountView => ({
    provider,
    ordinal: 0,
    instanceId: provider,
    createdAt: NATIVE_ACCOUNT_CREATED_AT,
    agent: { generation: 1, state: "connected", authMethod: "oauth" },
  });

  const getSnapshot: ProviderAccountsShape["getSnapshot"] = Effect.gen(function* () {
    const providers = yield* Effect.forEach(SUPPORTED_PROVIDERS, (provider) =>
      Effect.gen(function* () {
        const { settings, views } = yield* readProviderAccounts(provider);
        const visible: Array<ProviderAccountView> = [nativeAccountView(provider)];
        const hiddenAccounts: Array<ProviderAccountView> = [];
        for (const { record, hidden } of views) {
          const route = routeForSlot(settings, provider, record.ordinal, record.createdAt);
          const view = {
            ...toView(record),
            ...(route ? { instanceId: route.instanceId, displayName: route.displayName } : {}),
          };
          (hidden ? hiddenAccounts : visible).push(view);
        }
        return {
          provider,
          activeOrdinal: (yield* storage.readActiveOrdinal(provider)) ?? 0,
          accounts: visible,
          hiddenAccounts,
          capabilities: authCapabilities(provider),
        };
      }),
    );
    return { providers } satisfies ProviderAccountsSnapshot;
  }).pipe(Effect.mapError(fail("providerAccounts.getSnapshot")));

  const service: ProviderAccountsShape = {
    getSnapshot,
    beginConnect: (input) =>
      connect.beginConnect(input).pipe(
        Effect.tap(() =>
          input.kind === "agent-api-key" ? readProviderAccounts(input.provider) : Effect.void,
        ),
        Effect.mapError(fail("providerAccounts.beginConnect")),
      ),
    getConnectStatus: (input) =>
      connect.getConnectStatus(input.operationId).pipe(
        Effect.tap((status) =>
          status.state === "succeeded" ? readProviderAccounts(status.provider) : Effect.void,
        ),
        Effect.mapError(fail("providerAccounts.getConnectStatus")),
      ),
    cancelConnect: (input) =>
      connect
        .cancelConnect(input.operationId)
        .pipe(Effect.mapError(fail("providerAccounts.cancelConnect"))),
    setActive: (input) =>
      connect
        .setActive(input.provider, input.ordinal)
        .pipe(Effect.mapError(fail("providerAccounts.setActive"))),
    disconnectBinding: (input) =>
      connect.disconnectBinding(input.provider, input.ordinal, input.surface).pipe(
        Effect.tap(() => readProviderAccounts(input.provider)),
        Effect.mapError(fail("providerAccounts.disconnectBinding")),
      ),
    hide: (input) =>
      connect
        .hide(input.provider, input.ordinal, input.hidden)
        .pipe(
          Effect.andThen(readProviderAccounts(input.provider)),
          Effect.asVoid,
          Effect.mapError(fail("providerAccounts.hide")),
        ),
    launch: (input) =>
      input.surface === "app"
        ? appLaunch
            .planAppLaunch({
              provider: input.provider,
              ...(input.ordinal !== undefined ? { explicitOrdinal: input.ordinal } : {}),
            })
            .pipe(
              Effect.flatMap((plan) =>
                appLaunch.launchApp(plan).pipe(
                  Effect.map(() => ({
                    launched: true,
                    ordinal: plan.ordinal,
                    supportLevel: plan.supportLevel,
                  })),
                ),
              ),
              Effect.mapError(fail("providerAccounts.launch")),
            )
        : // Standalone agent CLI launching ships with the launcher work; resolve only.
          resolver
            .resolveAccountLaunch({
              provider: input.provider,
              surface: input.surface,
              ...(input.ordinal !== undefined ? { explicitOrdinal: input.ordinal } : {}),
            })
            .pipe(
              Effect.map((resolved) => ({
                launched: false,
                ordinal: resolved.ordinal,
                supportLevel: resolved.supportLevel,
              })),
              Effect.mapError(fail("providerAccounts.launch")),
            ),
    getIntegrationStatus: cliIntegration.getStatus.pipe(
      Effect.mapError(fail("providerAccounts.getIntegrationStatus")),
    ),
    updateCliIntegration: (input) =>
      cliIntegration
        .update(input.enabled)
        .pipe(Effect.mapError(fail("providerAccounts.updateCliIntegration"))),
    getDoctorReport: doctor.generate.pipe(
      Effect.mapError(fail("providerAccounts.getDoctorReport")),
    ),
    getThreadBinding: (input) =>
      Effect.gen(function* () {
        const binding = Option.getOrUndefined(yield* directory.getBinding(input.threadId));
        const accountBinding =
          binding === undefined
            ? undefined
            : readAccountBindingFromRuntimePayload(binding.runtimePayload);
        if (
          binding === undefined ||
          accountBinding === undefined ||
          !Schema.is(SupportedAccountProvider)(binding.provider)
        ) {
          return {};
        }
        const settings = yield* serverSettings.getSettings;
        const boundInstanceId = binding.providerInstanceId ?? binding.provider;
        const existingRoute = resolveProviderInstance(settings, { instanceId: boundInstanceId });
        const route = existingRoute?.raw.managedAccount
          ? existingRoute
          : routeForSlot(
              settings,
              binding.provider,
              accountBinding.ordinal,
              accountBinding.ordinal > 0
                ? (yield* storage.readAccount(binding.provider, accountBinding.ordinal))?.createdAt
                : undefined,
            );
        return {
          binding: {
            provider: binding.provider,
            ordinal: accountBinding.ordinal,
            agentGeneration: accountBinding.agentGeneration,
            ...(route ? { instanceId: route.instanceId } : {}),
            boundInstanceId,
          },
        };
      }).pipe(Effect.mapError(fail("providerAccounts.getThreadBinding"))),
    resolveLaunch: (input) =>
      resolver
        .resolveAccountLaunch(input)
        .pipe(Effect.mapError(fail("providerAccounts.resolveLaunch"))),
    withCurrentAgentGeneration: (
      { provider, ordinal, generation, expectedAccountCreatedAt, requireVisible },
      commit,
    ) =>
      storage
        .withProviderLock(
          provider,
          Effect.gen(function* () {
            const account = yield* storage.readAccount(provider, ordinal);
            if (
              account?.agent?.state !== "connected" ||
              account.agent.generation !== generation ||
              (expectedAccountCreatedAt !== undefined &&
                account.createdAt !== expectedAccountCreatedAt) ||
              (requireVisible === true && (yield* storage.isAccountHidden(provider, ordinal)))
            ) {
              return yield* new ProviderAccountsError({
                operation: "providerAccounts.withCurrentAgentGeneration",
                detail: "The account was reconnected again. Refresh before renewing it.",
              });
            }
            return yield* commit;
          }),
        )
        .pipe(
          Effect.catchTag("ProviderAccountStorageError", (cause) =>
            Effect.fail(fail("providerAccounts.withCurrentAgentGeneration")(cause)),
          ),
        ),
    planAppLaunch: (input) =>
      appLaunch.planAppLaunch(input).pipe(Effect.mapError(fail("providerAccounts.planAppLaunch"))),
  };

  return service;
});

export const ProviderAccountsLive = Layer.effect(ProviderAccounts, makeProviderAccounts);
