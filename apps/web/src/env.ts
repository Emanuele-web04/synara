/** The preload script sets window.nativeApi via contextBridge before any web-app code runs, so this is reliable at module load. */
export const isElectron =
  typeof window !== "undefined" &&
  (window.desktopBridge !== undefined || window.nativeApi !== undefined);
