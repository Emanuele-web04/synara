import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";

import "@fontsource-variable/jetbrains-mono";
import "./index.css";

import { appHistory } from "./appNavigation";
import { revealHubsRailItemOnce } from "./appSettings";
import { getRouter } from "./router";
import { APP_DISPLAY_NAME } from "./branding";
import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { readWorkspaceFrame } from "./lib/hosts/workspaceFrame";
import { readDesktopWindowTranslucency } from "./lib/desktopWindowTranslucency";
import { installGlassOverlayCutout } from "./lib/glassOverlayCutout";
import { trackProductNavigation } from "./lib/productAnalytics";
import { installRendererErrorDiagnostics } from "./lib/rendererErrorDiagnostics";
import { installFeedbackLog } from "./lib/feedbackLog";
const disposeFeedbackLog = installFeedbackLog();
if (import.meta.hot) import.meta.hot.dispose(() => disposeFeedbackLog?.());
const disposeRendererDiagnostics = installRendererErrorDiagnostics();
if (import.meta.hot) import.meta.hot.dispose(() => disposeRendererDiagnostics?.());

// Before the first render: settings hooks read the stored rail on mount.
revealHubsRailItemOnce();

const router = getRouter(appHistory);
void Promise.resolve(router.loadRouteChunk(router.routesById["/_chat/$threadId"])).catch(
  () => undefined,
);
const disposeProductNavigation = router.subscribe("onResolved", ({ toLocation, pathChanged }) => {
  if (pathChanged) trackProductNavigation(toLocation.pathname);
});
if (import.meta.hot) import.meta.hot.dispose(disposeProductNavigation);
const rootElement = document.getElementById("root") as HTMLElement;

document.title = APP_DISPLAY_NAME;
if (readWorkspaceFrame()) document.documentElement.dataset.workspaceFrame = "true";

if (isDesktopPresentation) {
  document.documentElement.dataset.runtime = "electron";
  // Vibrancy and Hyprland blur windows are transparent, so backdrop-filter cannot hide page content; cut the page out under overlays.
  if (readDesktopWindowTranslucency() !== null) {
    document.documentElement.dataset.windowTransparent = "true";
    const disposeGlassOverlayCutout = installGlassOverlayCutout(rootElement);
    if (import.meta.hot) import.meta.hot.dispose(disposeGlassOverlayCutout);
  }
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
);
