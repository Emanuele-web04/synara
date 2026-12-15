import { Effect, Layer } from "effect";
import { homedir } from "node:os";
import * as path from "node:path";

import { makeBootOwnershipStore, NULL_BOOT_OWNERSHIP } from "../bootOwnership.ts";
import { DeviceManager } from "../DeviceManager.ts";
import { IosSimulatorBackend } from "../IosSimulatorBackend.ts";
import { DeviceService, type DeviceServiceShape } from "../Services/DeviceService.ts";

export interface DeviceServiceLiveOptions {
  readonly platform?: NodeJS.Platform;
  readonly bootOwnershipPath?: string;
}

/** Resolved here because this layer is built before ServerConfig is in scope; a wrong path only costs crash recovery. */
function defaultBootOwnershipPath(): string {
  const baseDir = process.env.SYNARA_HOME?.trim() || path.join(homedir(), ".synara");
  const stateDir = path.join(baseDir, process.env.VITE_DEV_SERVER_URL ? "dev" : "userdata");
  return path.join(stateDir, "device-boot-ownership.json");
}

export function makeDeviceServiceLayer(options: DeviceServiceLiveOptions = {}) {
  return Layer.effect(
    DeviceService,
    Effect.gen(function* () {
      const platform = options.platform ?? process.platform;
      const backend = new IosSimulatorBackend({ platform });
      const bootOwnership =
        platform === "darwin"
          ? makeBootOwnershipStore(options.bootOwnershipPath ?? defaultBootOwnershipPath())
          : NULL_BOOT_OWNERSHIP;
      const manager = new DeviceManager({ backend, bootOwnership });

      if (platform === "darwin") {
        yield* Effect.promise(async () => {
          const reclaimed = await manager.reclaimOrphanedBoots().catch(() => []);
          if (reclaimed.length > 0) {
            console.info(
              `[device] shut down ${reclaimed.length} simulator(s) left booted by a previous ` +
                `Synara run: ${reclaimed.join(", ")}`,
            );
          }
        });
      }

      yield* Effect.addFinalizer(() => Effect.promise(() => manager.dispose()));
      return { supported: platform === "darwin", manager } satisfies DeviceServiceShape;
    }),
  );
}

export const DeviceServiceLive = makeDeviceServiceLayer();
