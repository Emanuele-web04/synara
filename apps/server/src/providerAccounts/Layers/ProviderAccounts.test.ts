import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Option } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ProviderSessionDirectory } from "../../provider/Services/ProviderSessionDirectory";
import type { ProviderSessionDirectoryShape } from "../../provider/Services/ProviderSessionDirectory";
import { ServerSettingsService } from "../../serverSettings";
import { makeProviderAccounts } from "./ProviderAccounts";

const stubDirectory: ProviderSessionDirectoryShape = {
  upsert: () => Effect.void,
  getProvider: () => Effect.die("unused"),
  getBinding: () => Effect.succeed(Option.none()),
  remove: () => Effect.void,
  listThreadIds: () => Effect.succeed([]),
  listBindings: () => Effect.succeed([]),
};

describe("ProviderAccounts live service", () => {
  let root: string;
  let previousHome: string | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "synara-accounts-live-"));
    previousHome = process.env.SYNARA_ACCOUNT_HOME;
    process.env.SYNARA_ACCOUNT_HOME = root;
  });

  afterEach(() => {
    if (previousHome === undefined) {
      delete process.env.SYNARA_ACCOUNT_HOME;
    } else {
      process.env.SYNARA_ACCOUNT_HOME = previousHome;
    }
    rmSync(root, { recursive: true, force: true });
  });

  const makeHarness = (providerInstances = {}) =>
    Effect.runPromise(
      Effect.gen(function* () {
        return {
          service: yield* makeProviderAccounts,
          settings: yield* ServerSettingsService,
        };
      }).pipe(
        Effect.provideService(ProviderSessionDirectory, stubDirectory),
        Effect.provide(ServerSettingsService.layerTest({ providerInstances })),
      ),
    );
  const makeService = () => makeHarness().then(({ service }) => service);

  it("synthesizes the native account zero for every provider in the snapshot", async () => {
    const service = await makeService();
    const snapshot = await Effect.runPromise(service.getSnapshot);
    expect(snapshot.providers.map((entry) => entry.provider)).toEqual([
      "codex",
      "claudeAgent",
      "cursor",
      "grok",
    ]);
    for (const entry of snapshot.providers) {
      expect(entry.activeOrdinal).toBe(0);
      expect(entry.accounts[0]).toMatchObject({
        ordinal: 0,
        agent: { state: "connected" },
      });
      expect(entry.capabilities.app.supportLevel).toBe("unsupported");
    }
  });

  it("keeps account zero first even alongside managed accounts", async () => {
    const service = await makeService();
    await Effect.runPromise(
      service.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "xai-test-1" }),
    );
    const snapshot = await Effect.runPromise(service.getSnapshot);
    const grok = snapshot.providers.find((entry) => entry.provider === "grok");
    expect(grok?.accounts.map((account) => account.ordinal)).toEqual([0, 1]);
    expect(grok?.activeOrdinal).toBe(0);
  });

  it("publishes a stable managed route without changing other routes or selecting a default", async () => {
    const occupied = "managed-grok-1";
    const { service, settings } = await makeHarness({ [occupied]: { driver: "grok" } });
    const initialSettings = await Effect.runPromise(settings.getSettings);
    await Effect.runPromise(
      service.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "xai-test-first" }),
    );
    const getGrokAccounts = () =>
      Effect.runPromise(service.getSnapshot).then(
        (snapshot) => snapshot.providers.find((provider) => provider.provider === "grok")!,
      );
    const first = await getGrokAccounts();
    const instanceId = first.accounts.find((account) => account.ordinal === 1)!.instanceId!;
    expect(instanceId).not.toBe(occupied);
    expect(first.activeOrdinal).toBe(0);
    const connected = await Effect.runPromise(settings.getSettings);
    expect(connected.newThreadDefaults).toEqual(initialSettings.newThreadDefaults);
    expect(connected.providerInstances[occupied]).toEqual(
      initialSettings.providerInstances[occupied],
    );
    expect(connected.providerInstances[instanceId]).toMatchObject({
      driver: "grok",
      enabled: true,
      managedAccount: { ordinal: 1, hidden: false },
    });
    expect(JSON.stringify(connected.providerInstances[instanceId])).not.toContain("xai-test-first");
    await expect(
      Effect.runPromise(
        service.resolveLaunch({
          provider: "grok",
          surface: "agent",
          explicitOrdinal: 1,
          expectedAccountCreatedAt: "1970-01-01T00:00:00.000Z",
        }),
      ),
    ).rejects.toMatchObject({ detail: expect.stringContaining("does not exist") });

    await Effect.runPromise(
      settings.updateSettings({
        providerInstances: { [occupied]: { driver: "grok", displayName: "Existing" } },
      }),
    );
    expect((await Effect.runPromise(settings.getSettings)).providerInstances[instanceId]).toEqual(
      connected.providerInstances[instanceId],
    );
    await expect(
      Effect.runPromise(
        settings.updateSettingsView({
          providerInstanceChanges: {
            [instanceId]: { before: connected.providerInstances[instanceId]!, after: null },
          },
        }),
      ),
    ).rejects.toMatchObject({
      detail: "Managed provider instances are owned by provider accounts.",
    });

    await Effect.runPromise(service.hide({ provider: "grok", ordinal: 1, hidden: true }));
    expect((await getGrokAccounts()).hiddenAccounts?.[0]).toMatchObject({ instanceId });
    expect(
      (await Effect.runPromise(settings.getSettings)).providerInstances[instanceId]?.managedAccount
        ?.hidden,
    ).toBe(true);
    await expect(
      Effect.runPromise(
        service.resolveLaunch({
          provider: "grok",
          explicitOrdinal: 1,
          surface: "agent",
          requireVisible: true,
        }),
      ),
    ).rejects.toMatchObject({ detail: expect.stringContaining("hidden") });

    await Effect.runPromise(service.hide({ provider: "grok", ordinal: 1, hidden: false }));
    await Effect.runPromise(
      service.beginConnect({
        kind: "agent-api-key",
        provider: "grok",
        ordinal: 1,
        apiKey: "xai-test-second",
      }),
    );
    expect((await getGrokAccounts()).accounts[1]).toMatchObject({
      instanceId,
      agent: { generation: 2 },
    });
    expect((await Effect.runPromise(settings.getSettings)).newThreadDefaults).toEqual(
      initialSettings.newThreadDefaults,
    );
    await Effect.runPromise(
      service.disconnectBinding({ provider: "grok", ordinal: 1, surface: "agent" }),
    );
    expect(
      (await Effect.runPromise(settings.getSettings)).providerInstances[instanceId]?.enabled,
    ).toBe(false);
  });

  it("does not reuse a missing account's route when a new record has the same ordinal", async () => {
    const { settings } = await makeHarness();
    const original = await Effect.runPromise(
      settings.syncManagedProviderSlots("grok", [
        {
          ordinal: 2,
          createdAt: "2026-01-01T00:00:00.000Z",
          connected: true,
          hidden: false,
        },
      ]),
    );
    const oldId = Object.keys(original.providerInstances).find(
      (id) => original.providerInstances[id]?.managedAccount?.ordinal === 2,
    )!;
    await Effect.runPromise(settings.syncManagedProviderSlots("grok", []));
    const replacement = await Effect.runPromise(
      settings.syncManagedProviderSlots("grok", [
        {
          ordinal: 2,
          createdAt: "2026-02-01T00:00:00.000Z",
          connected: true,
          hidden: false,
        },
      ]),
    );
    expect(replacement.providerInstances[oldId]).toMatchObject({
      enabled: false,
      managedAccount: { hidden: true, createdAt: "2026-01-01T00:00:00.000Z" },
    });
    const replacementId = Object.keys(replacement.providerInstances).find(
      (id) =>
        replacement.providerInstances[id]?.managedAccount?.createdAt === "2026-02-01T00:00:00.000Z",
    )!;
    expect(replacementId).toBeTruthy();
    expect(replacementId).not.toBe(oldId);
    expect(replacement.providerInstances[replacementId]?.enabled).toBe(true);
  });

  it("commits a binding only to the current connected credential generation", async () => {
    const service = await makeService();
    await Effect.runPromise(
      service.beginConnect({ kind: "agent-api-key", provider: "grok", apiKey: "xai-test-1" }),
    );
    await Effect.runPromise(
      service.beginConnect({
        kind: "agent-api-key",
        provider: "grok",
        apiKey: "xai-test-2",
        ordinal: 1,
      }),
    );
    let commits = 0;
    const commit = Effect.sync(() => ++commits);
    await expect(
      Effect.runPromise(
        service.withCurrentAgentGeneration({ provider: "grok", ordinal: 1, generation: 1 }, commit),
      ),
    ).rejects.toMatchObject({
      detail: "The account was reconnected again. Refresh before renewing it.",
    });
    expect(commits).toBe(0);
    await expect(
      Effect.runPromise(
        service.withCurrentAgentGeneration({ provider: "grok", ordinal: 1, generation: 2 }, commit),
      ),
    ).resolves.toBe(1);
  });

  it("reports real CLI integration status instead of hard-coded stubs", async () => {
    const service = await makeService();
    const status = await Effect.runPromise(service.getIntegrationStatus);
    expect(status.shimDir).toBe(join(root, "bin"));
    expect(status.launcherInstalled).toBe(false);
    expect(typeof status.shimDirOnPath).toBe("boolean");
    expect(typeof status.launcherEntryExists).toBe("boolean");
    const doctor = await Effect.runPromise(service.getDoctorReport);
    expect(doctor.checks.some((check) => check.id === "cli-integration")).toBe(true);
  });

  it("surfaces an interrupted OAuth connect as failed after a service restart", async () => {
    // A pending directory with metadata left behind by a crashed process.
    const operationId = "11111111-2222-4333-8444-555555555555";
    const pendingDir = join(root, "pending", "codex", operationId);
    mkdirSync(pendingDir, { recursive: true });
    writeFileSync(
      join(pendingDir, "operation.json"),
      JSON.stringify({ operationId, provider: "codex", surface: "agent", authMethod: "oauth" }),
    );
    const restarted = await makeService();
    const status = await Effect.runPromise(restarted.getConnectStatus({ operationId }));
    expect(status.state).toBe("failed");
    expect(status.error).toMatch(/interrupted by a server restart/);
    expect(existsSync(pendingDir)).toBe(true);
  });
});
