// electron-updater is CommonJS and defines autoUpdater as a getter. Node's
// dynamic-import namespace does not expose that getter as a named export.
type ElectronUpdaterModule = typeof import("electron-updater");

export async function importElectronUpdater(): Promise<ElectronUpdaterModule> {
  const namespace = await import("electron-updater");
  return ("default" in namespace ? namespace.default : namespace) as ElectronUpdaterModule;
}
