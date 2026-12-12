// FILE: AppSnapPermissionGuide.test.tsx
// Purpose: The guide must name the page the running macOS shows, and ask for
//          the list's own control instead of a drag.
// Layer: Component rendering tests

import type { DesktopAppSnapSettingsPane } from "@synara/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AppSnapPermissionGuide } from "./AppSnapPermissionGuide";

function renderGuide(pane: DesktopAppSnapSettingsPane, osVersion: string | null): string {
  return renderToStaticMarkup(
    <AppSnapPermissionGuide
      pane={pane}
      appDisplayName="Synara"
      osVersion={osVersion}
      waiting
      onOpenSettings={() => undefined}
      onRestart={() => undefined}
    />,
  );
}

describe("AppSnapPermissionGuide", () => {
  it("names the page 27.0 shows, and the one it replaced before that", () => {
    expect(renderGuide("accessibility", "27.0.1")).toContain(
      "Open Device Control and Data Access settings",
    );
    expect(renderGuide("accessibility", "26.5.1")).toContain("Open Accessibility settings");
  });

  it("directs desktop control to the override pane and keeps app access limited from 27.3", () => {
    expect(renderGuide("accessibility", "27.2.9")).not.toContain(
      "System &amp; App Protection Override",
    );
    const guide = renderGuide("accessibility", "27.3.1");
    expect(guide).toContain("Open Privacy &amp; Security settings");
    expect(guide).toContain("open System &amp; App Protection Override");
    expect(guide).toContain("Choose Apps and select only the apps Synara should control");
    expect(guide).not.toContain("Open Accessibility settings");
  });

  it("names no page when the macOS is unknown, only Privacy & Security", () => {
    // A browser tab has no macOS version to trust. Naming one page is how this
    // copy told macOS 15+ users to open "Screen Recording", a page it retired.
    const guide = renderGuide("screen-recording", null);
    expect(guide).toContain("Open Privacy &amp; Security settings");
    expect(guide).not.toContain("Screen Recording settings");
    expect(guide).not.toContain("Screen &amp; System Audio Recording");
    expect(guide).not.toContain("In Privacy &amp; Security, open");
    expect(guide).toContain("Turn Synara on in the list");
  });

  it("shows the combined screen recording pane on later Sonoma releases", () => {
    expect(renderGuide("screen-recording", "15.0")).toContain(
      "Open Screen &amp; System Audio Recording settings",
    );
    expect(renderGuide("screen-recording", "14.6")).toContain(
      "Open Screen &amp; System Audio Recording settings",
    );
    expect(renderGuide("screen-recording", "14.2")).toContain(
      "Open Privacy &amp; Security settings",
    );
    expect(renderGuide("screen-recording", "13.6")).toContain("Open Screen Recording settings");
  });

  it("asks for the list's own add control, never a drag", () => {
    expect(renderGuide("accessibility", "27.0.1")).toContain(
      "press Add and choose it from Applications",
    );
  });
});
