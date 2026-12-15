import type { WebContents } from "electron";

/** A page can navigate its own srcdoc frame and carry data out in the URL; content security policy cannot stop that. */
export function isAllowedAppSubframeNavigation(url: string): boolean {
  return url === "about:srcdoc" || url === "about:blank";
}

export function attachAppSubframeNavigationGuard(
  webContents: Pick<WebContents, "on" | "mainFrame">,
): void {
  webContents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame || isAllowedAppSubframeNavigation(event.url)) return;
    const main = webContents.mainFrame;
    if (event.frame?.parent === main) {
      const workspaceUrl = new URL(main.url);
      workspaceUrl.search = "";
      workspaceUrl.hash = "";
      if (workspaceUrl.protocol === "http:" || workspaceUrl.protocol === "https:")
        workspaceUrl.pathname = "/";
      const documentUrl = workspaceUrl.toString();
      const initialized = event.frame.url === documentUrl;
      const ownedNavigation =
        (event.initiator === main &&
          (initialized || event.frame.url === "" || event.frame.url === "about:blank")) ||
        (initialized && event.initiator === event.frame);
      if (ownedNavigation && event.url === documentUrl) return;
    }
    event.preventDefault();
  });
}
