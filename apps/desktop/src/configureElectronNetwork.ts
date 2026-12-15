// FILE: configureElectronNetwork.ts
// Purpose: Applies BetterWright's required Chromium network switches before app.ready
//          without loading betterwright/electron (which pulls in `ws` at module eval).
// Layer: Desktop startup helper
// Exports: configureDesktopElectronNetwork

import type { App } from "electron";

// Matches betterwright/electron's configureElectronNetwork() switches.
// Tested for parity in configureElectronNetwork.test.ts so BetterWright upgrades
// that add new switches are caught immediately.
export function configureDesktopElectronNetwork(
  commandLine: App["commandLine"],
  isReady: boolean,
): void {
  if (isReady) {
    throw new Error("Configure the browser network before app.ready.");
  }
  commandLine.appendSwitch("disable-quic");
  commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");
}
