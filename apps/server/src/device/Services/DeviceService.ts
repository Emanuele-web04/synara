import { ServiceMap } from "effect";

import type { DeviceManager } from "../DeviceManager.ts";

export interface DeviceServiceShape {
  readonly supported: boolean;
  readonly manager: DeviceManager;
}

export class DeviceService extends ServiceMap.Service<DeviceService, DeviceServiceShape>()(
  "synara/device/Services/DeviceService",
) {}
