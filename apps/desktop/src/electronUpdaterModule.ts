type ElectronUpdaterModule = typeof import("electron-updater");

export async function importElectronUpdater(): Promise<ElectronUpdaterModule> {
  const namespace = await import("electron-updater");
  return ("default" in namespace ? namespace.default : namespace) as ElectronUpdaterModule;
}
