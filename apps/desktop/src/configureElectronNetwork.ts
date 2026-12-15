import type { App } from "electron";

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
