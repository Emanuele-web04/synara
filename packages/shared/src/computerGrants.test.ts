import { describe, expect, it } from "vitest";

import {
  computerPermissionGrantMessageKey,
  computerPermissionPaneKey,
  computerPermissionPaneMessageKey,
  computerPermissionSetupMessage,
  computerGrantsBlockControl,
  computerStaleGrantAdvice,
  listComputerPermissionPages,
  listComputerPermissions,
  sortComputerPermissions,
  missingComputerAppSnapPermissions,
} from "./computerGrants";

describe("computer permission copy", () => {
  it("requires positive AppSnap grant evidence for every Computer permission", () => {
    expect(
      missingComputerAppSnapPermissions({
        screenRecordingPermission: "denied",
        inputMonitoringPermission: "unknown",
      }),
    ).toEqual(["accessibility", "screenRecording", "inputMonitoring"]);
    expect(
      missingComputerAppSnapPermissions({
        accessibilityPermission: "granted",
        screenRecordingPermission: "granted",
        inputMonitoringPermission: "denied",
      }),
    ).toEqual(["inputMonitoring"]);
    expect(
      missingComputerAppSnapPermissions({
        accessibilityPermission: "granted",
        screenRecordingPermission: "granted",
        inputMonitoringPermission: "granted",
      }),
    ).toEqual([]);
  });
  it("names grants in one fixed order whatever order they arrive in", () => {
    // Two surfaces describing the same state as "Screen Recording and
    // Accessibility" and "Accessibility and Screen Recording" is how this got
    // centralised in the first place.
    expect(sortComputerPermissions(["screenRecording", "accessibility"])).toEqual([
      "accessibility",
      "screenRecording",
    ]);
    expect(listComputerPermissions(["screenRecording", "accessibility"])).toBe(
      "Accessibility and Screen Recording",
    );
    expect(listComputerPermissions(["screenRecording"])).toBe("Screen Recording");
    expect(listComputerPermissions([])).toBe("");
    expect(listComputerPermissions(["inputMonitoring", "screenRecording", "accessibility"])).toBe(
      "Accessibility, Screen Recording and Input Monitoring",
    );
  });

  it("explains a stale grant on an ad-hoc build, naming the right tccutil service", () => {
    const advice = computerStaleGrantAdvice(
      ["accessibility", "screenRecording"],
      "adhoc",
      "com.emanueledipietro.synara.dev",
    );
    expect(advice).toContain("add the current build again");
    expect(advice).not.toContain("Synara has cleared");
    expect(advice).toContain("tccutil reset Accessibility com.emanueledipietro.synara.dev");
    // `ScreenCapture`, not "Screen Recording": the label is not the service name,
    // and a user who types the label gets an error instead of a reset.
    expect(advice).toContain("tccutil reset ScreenCapture com.emanueledipietro.synara.dev");
  });

  it("names the responsible app rather than assuming the released one", () => {
    // A `.dev` flavor resetting the production identifier would revoke a
    // separately installed Synara's grants and fix nothing here.
    const advice = computerStaleGrantAdvice(
      ["accessibility"],
      "adhoc",
      "com.example.synara.canary",
    );
    expect(advice).toContain("tccutil reset Accessibility com.example.synara.canary");
    expect(advice).not.toContain("com.emanueledipietro.synara");
  });

  it("withholds the tccutil sentence when no responsible bundle id is known", () => {
    // Better to say nothing than to hand the user a command that resets some
    // other Synara. The System Settings advice still stands on its own.
    for (const bundleId of [undefined, "", "   ", "not a bundle identifier", "com.example/path"]) {
      const advice = computerStaleGrantAdvice(["accessibility"], "adhoc", bundleId);
      expect(advice).toContain("add the current build again");
      expect(advice).not.toContain("tccutil");
      expect(advice).not.toContain("If none appears");
    }
    expect(computerPermissionSetupMessage(["accessibility"], "adhoc")).not.toContain("tccutil");
  });

  it("says nothing about stale grants on a signed build", () => {
    expect(computerStaleGrantAdvice(["accessibility"], "signed", "com.example.app")).toBeNull();
    const message = computerPermissionSetupMessage(["accessibility"], "signed", "com.example.app");
    expect(message).toContain("Accessibility");
    expect(message).toContain("System Settings");
    expect(message).not.toContain("tccutil");
  });

  it("puts the stale-grant explanation into the ad-hoc setup message", () => {
    const message = computerPermissionSetupMessage(
      ["accessibility"],
      "adhoc",
      "com.emanueledipietro.synara",
    );
    expect(message).toContain("System Settings");
    expect(message).toContain("tccutil reset Accessibility com.emanueledipietro.synara");
  });
});

describe("computerGrantsBlockControl", () => {
  it("separates the grant that stops everything from the one that only blinds", () => {
    // The whole point of the split: a missing Screen Recording grant leaves the
    // window list, the accessibility tree and every input working, and telling
    // an agent to stop over it costs the user the task.
    expect(computerGrantsBlockControl(["accessibility"])).toBe(true);
    expect(computerGrantsBlockControl(["accessibility", "screenRecording"])).toBe(true);
    expect(computerGrantsBlockControl(["screenRecording"])).toBe(false);
    expect(computerGrantsBlockControl(["inputMonitoring"])).toBe(true);
    expect(computerGrantsBlockControl([])).toBe(false);
  });
});

describe("naming the System Settings pane a grant lives in", () => {
  it("names the page each macOS opens, and no page when it cannot read the version", () => {
    // Verified against the panes on macOS 27.0.1: `Privacy_Accessibility` opens
    // a page titled "Device Control and Data Access", `Privacy_ScreenCapture`
    // one titled "Screen & System Audio Recording". Copy that says
    // "Accessibility" sends the user hunting a page that is not there.
    expect(computerPermissionPaneKey("accessibility", "27.0.1")).toBe("deviceControlAndDataAccess");
    expect(computerPermissionPaneKey("accessibility", "26.5.1")).toBe("accessibility");
    expect(computerPermissionPaneKey("screenRecording", "15.0")).toBe(
      "screenAndSystemAudioRecording",
    );
    expect(computerPermissionPaneKey("screenRecording", "14.4")).toBe(
      "screenAndSystemAudioRecording",
    );
    expect(listComputerPermissionPages(["screenRecording"], "14.2")).toBeNull();
    expect(computerPermissionPaneKey("screenRecording", "13.6")).toBe("screenRecording");
    expect(computerPermissionPaneKey("inputMonitoring", "27.0.1")).toBe("inputMonitoring");
    // No version is a claim of its own: every page name would be a guess, and
    // on a browser tab that guess named a pane macOS 15 had already renamed.
    for (const version of [undefined, null, "", "26A434", "27.0.1 (26A434)", "10.15.7"]) {
      expect(computerPermissionPaneKey("screenRecording", version)).toBeNull();
      expect(computerPermissionPaneMessageKey("screenRecording", version)).toBeNull();
    }
  });

  it("routes Synara's desktop control to System & App Protection Override from 27.3", () => {
    expect(computerPermissionPaneKey("accessibility", "27.2")).toBe("deviceControlAndDataAccess");
    for (const version of ["27.3", "27.3.1", "27.4", "28.0"]) {
      expect(computerPermissionPaneMessageKey("accessibility", version)).toBe(
        "settings:systemAndAppProtectionOverride",
      );
    }
    expect(computerPermissionPaneKey("screenRecording", "27.3")).toBe(
      "screenAndSystemAudioRecording",
    );
    expect(computerPermissionPaneKey("inputMonitoring", "27.3")).toBe("inputMonitoring");
  });

  it("names the page in setup copy only when the macOS is known", () => {
    expect(listComputerPermissionPages(["accessibility"], "27.0.1")).toBe(
      "Device Control and Data Access",
    );
    expect(listComputerPermissionPages(["accessibility"], "27.3")).toBe(
      "System & App Protection Override",
    );
    expect(listComputerPermissionPages(["screenRecording"], "15.0")).toBe(
      "Screen & System Audio Recording",
    );
    expect(listComputerPermissionPages(["screenRecording"], "14.6")).toBe(
      "Screen & System Audio Recording",
    );
    expect(listComputerPermissionPages(["screenRecording", "inputMonitoring"], null)).toBeNull();

    const known = computerPermissionSetupMessage(["accessibility"], "signed", undefined, "27.0.1");
    expect(known).toContain("needs Device Control and Data Access");
    expect(known).not.toContain("needs Accessibility");
    const unknown = computerPermissionSetupMessage(["accessibility"], "signed", undefined, null);
    expect(unknown).toContain("needs Accessibility");
    expect(unknown).toContain("System Settings › Privacy & Security");
  });

  it("names the grant a pane holds for copy about the grant itself", () => {
    expect(computerPermissionGrantMessageKey("accessibility")).toBe("settings:accessibility");
    expect(computerPermissionGrantMessageKey("screen-recording")).toBe("settings:screenRecording");
    expect(computerPermissionGrantMessageKey("input-monitoring")).toBe("settings:inputMonitoring");
    // macOS 27 renamed the accessibility grant along with its page, while screen
    // recording kept its grant name under a page renamed in Sonoma.
    expect(listComputerPermissions(["accessibility", "screenRecording"], "27.0.1")).toBe(
      "Device Control and Data Access and Screen Recording",
    );
    expect(listComputerPermissions(["accessibility"], "27.3")).toBe(
      "System & App Protection Override",
    );
    expect(listComputerPermissions(["accessibility"], "26.5.1")).toBe("Accessibility");
    expect(listComputerPermissions(["accessibility"], null)).toBe("Accessibility");
    expect(computerPermissionGrantMessageKey("accessibility", "27.0.1")).toBe(
      "settings:deviceControlAndDataAccess",
    );
    expect(computerPermissionGrantMessageKey("accessibility", "27.3")).toBe(
      "settings:systemAndAppProtectionOverride",
    );
    expect(computerPermissionGrantMessageKey("screen-recording", "27.0.1")).toBe(
      "settings:screenRecording",
    );
  });
});
