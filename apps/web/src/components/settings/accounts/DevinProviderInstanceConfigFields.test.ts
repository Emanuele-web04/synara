// FILE: DevinProviderInstanceConfigFields.test.ts
// Purpose: Verifies the Devin instance config writes round-trip from the account editor
//          through the settings patch and server materialization into start options.
// Layer: Settings UI tests

import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@synara/contracts";
import {
  deriveProviderInstances,
  providerStartOptionsFromInstance,
} from "@synara/shared/providerInstances";
import { describe, expect, it } from "vitest";

import {
  AppSettingsSchema,
  buildProviderInstanceSettingsPatch,
  type AppSettings,
} from "~/appSettings";

import {
  devinExecutionConfigPatch,
  parseDevinRefusalFallback,
} from "./DevinProviderInstanceConfigFields";

const defaults = AppSettingsSchema.makeUnsafe({});

function devinWorkSettings(config: Record<string, unknown>): AppSettings {
  return {
    ...defaults,
    providerInstances: {
      devin_work: {
        driver: "devin",
        displayName: "Work",
        enabled: true,
        config,
      },
    },
  } as AppSettings;
}

/** One editor write, exactly as the account editor's updateConfig adapter issues it. */
function writeConfig(
  settings: AppSettings,
  instanceId: string,
  configPatch: Record<string, unknown>,
): AppSettings {
  const patch = buildProviderInstanceSettingsPatch(settings, instanceId, {
    config: configPatch,
  });
  if (!patch || !("providerInstances" in patch)) throw new Error("expected an instance patch");
  return { ...settings, providerInstances: patch.providerInstances } as AppSettings;
}

/**
 * The server view of the accounts after a sync round trip: settings cross the wire as
 * JSON, so `undefined`-valued config keys written to clear a value never arrive.
 */
function serverInstancesAfterSync(
  settings: AppSettings,
): ReturnType<typeof deriveProviderInstances> {
  const synced = JSON.parse(
    JSON.stringify(settings.providerInstances),
  ) as ServerSettings["providerInstances"];
  return deriveProviderInstances({ ...DEFAULT_SERVER_SETTINGS, providerInstances: synced });
}

function devinWorkStartOptions(settings: AppSettings) {
  const instance = serverInstancesAfterSync(settings).find(
    (entry) => entry.instanceId === "devin_work",
  );
  if (!instance) throw new Error("devin_work did not materialize");
  return providerStartOptionsFromInstance(instance)?.devin;
}

describe("Devin instance config round trip", () => {
  it("materializes every launch option the editor writes into the instance start options", () => {
    let settings = devinWorkSettings({});
    settings = writeConfig(settings, "devin_work", devinExecutionConfigPatch("local"));
    settings = writeConfig(settings, "devin_work", { processModel: "daemon" });
    settings = writeConfig(settings, "devin_work", { agentType: "review" });
    settings = writeConfig(settings, "devin_work", { sandbox: true });
    settings = writeConfig(settings, "devin_work", { permissionMode: "accept-edits" });
    settings = writeConfig(settings, "devin_work", { verbosity: "detailed" });
    settings = writeConfig(settings, "devin_work", {
      refusalFallback: parseDevinRefusalFallback("claude-sonnet, gpt-5.5"),
    });

    expect(devinWorkStartOptions(settings)).toEqual({
      execution: "local",
      processModel: "daemon",
      agentType: "review",
      sandbox: true,
      permissionMode: "accept-edits",
      verbosity: "detailed",
      refusalFallback: ["claude-sonnet", "gpt-5.5"],
    });
  });

  it("merges successive writes key by key instead of replacing the config", () => {
    let settings = devinWorkSettings({});
    settings = writeConfig(settings, "devin_work", { binaryPath: "/opt/devin/bin/devin" });
    settings = writeConfig(settings, "devin_work", { verbosity: "verbose" });

    expect(devinWorkStartOptions(settings)).toEqual({
      binaryPath: "/opt/devin/bin/devin",
      verbosity: "verbose",
    });
  });

  it("clears the process model and sandbox when execution switches to cloud", () => {
    let settings = devinWorkSettings({ processModel: "daemon", sandbox: true });
    settings = writeConfig(settings, "devin_work", devinExecutionConfigPatch("cloud"));

    // validateDevinAcpSpawnConfig rejects cloud with any process model or sandbox;
    // the same write that selects cloud must remove both or the account could never
    // leave a combination its own editor disables.
    expect(devinWorkStartOptions(settings)).toEqual({ execution: "cloud" });
  });

  it("keeps the process model and sandbox when execution stays local", () => {
    let settings = devinWorkSettings({ processModel: "daemon", sandbox: true });
    settings = writeConfig(settings, "devin_work", devinExecutionConfigPatch("local"));

    expect(devinWorkStartOptions(settings)).toEqual({
      execution: "local",
      processModel: "daemon",
      sandbox: true,
    });
  });

  it("writes the clearing keys so the merge cannot retain a previous value", () => {
    const patch = devinExecutionConfigPatch("cloud");

    expect(Object.keys(patch).toSorted()).toEqual(["execution", "processModel", "sandbox"]);
  });

  it("materializes the agent type the user picks to resolve a cloud conflict", () => {
    let settings = devinWorkSettings({ execution: "cloud", agentType: "review" });
    settings = writeConfig(settings, "devin_work", { agentType: "default" });

    expect(devinWorkStartOptions(settings)).toEqual({ execution: "cloud", agentType: "default" });
  });
});

describe("parseDevinRefusalFallback", () => {
  it("splits on commas, trims entries, and drops empty ones", () => {
    expect(parseDevinRefusalFallback(" claude-sonnet , ,gpt-5.5,,  ")).toEqual([
      "claude-sonnet",
      "gpt-5.5",
    ]);
  });

  it("parses an empty input to an empty list", () => {
    expect(parseDevinRefusalFallback("")).toEqual([]);
  });
});
