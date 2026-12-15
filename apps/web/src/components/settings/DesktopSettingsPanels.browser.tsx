// FILE: DesktopSettingsPanels.browser.tsx
// Purpose: Lock the browser/native lifecycle behavior owned by the desktop settings panels.
// Layer: Browser UI test

import "../../index.css";

import type { DesktopAppSnapPermissionGuideState, DesktopAppSnapState } from "@synara/contracts";
import type { AppSettingsBinding } from "~/appSettings";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const harness = vi.hoisted(() => ({
  settings: {
    appSnapPlaySound: true,
    appSnapShortcut: { kind: "both-option-keys" as const },
    enableAppSnap: false,
    enableSystemTaskCompletionNotifications: false,
    enableTaskCompletionToasts: true,
  },
  defaults: {
    appSnapPlaySound: true,
    appSnapShortcut: { kind: "both-option-keys" as const },
    enableAppSnap: false,
    enableSystemTaskCompletionNotifications: false,
    enableTaskCompletionToasts: true,
  },
  updateSettings: vi.fn(),
  readBrowserPermission: vi.fn(() => "default"),
  requestBrowserPermission: vi.fn(),
  toastAdd: vi.fn(),
}));

vi.mock("~/env", () => ({ isElectron: false }));

vi.mock("~/notifications/taskCompletion", () => ({
  buildNotificationSettingsSupportText: (permission: string) => `Permission: ${permission}`,
  readBrowserNotificationPermissionState: harness.readBrowserPermission,
  requestBrowserNotificationPermission: harness.requestBrowserPermission,
}));

vi.mock("~/components/ui/toast", () => ({
  toastManager: { add: harness.toastAdd },
}));

import { AppSnapSettingsPanel, NotificationsSettingsPanel } from "./DesktopSettingsPanels";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function settingsBinding(): AppSettingsBinding {
  return {
    settings: harness.settings,
    defaults: harness.defaults,
    updateSettings: harness.updateSettings,
  } as unknown as AppSettingsBinding;
}

function AppSnapActivityHarness() {
  const [active, setActive] = useState(true);
  return (
    <QueryClientProvider client={queryClient}>
      <button type="button" onClick={() => setActive(false)}>
        Leave AppSnap
      </button>
      <button type="button" onClick={() => setActive(true)}>
        Return to AppSnap
      </button>
      <AppSnapSettingsPanel active={active} {...settingsBinding()} />
    </QueryClientProvider>
  );
}

const READY_STATE: DesktopAppSnapState = {
  platform: "macos",
  supported: true,
  enabled: true,
  status: "ready",
  shortcut: { kind: "both-option-keys" },
  inputMonitoringPermission: "granted",
  screenRecordingPermission: "granted",
  message: null,
  appDisplayName: "Synara (Dev)",
};

const DENIED_STATE: DesktopAppSnapState = {
  ...READY_STATE,
  status: "permission-required",
  message: "Allow the required macOS permissions, then try again.",
  inputMonitoringPermission: "denied",
  screenRecordingPermission: "denied",
};

function setDesktopBridge(value: unknown): void {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value,
  });
}

beforeEach(() => {
  harness.updateSettings.mockReset();
  harness.readBrowserPermission.mockReset().mockReturnValue("default");
  harness.requestBrowserPermission.mockReset();
  harness.toastAdd.mockReset();
  queryClient.clear();
  setDesktopBridge(undefined);
});

afterEach(() => {
  document.body.innerHTML = "";
  setDesktopBridge(undefined);
});

describe("NotificationsSettingsPanel", () => {
  it("keeps the preference disabled and explains a denied browser permission", async () => {
    harness.requestBrowserPermission.mockResolvedValue("denied");
    const mounted = await render(<NotificationsSettingsPanel active {...settingsBinding()} />);

    await mounted.getByLabelText("Desktop activity notifications").click();

    await vi.waitFor(() => {
      expect(harness.updateSettings).toHaveBeenCalledWith({
        enableSystemTaskCompletionNotifications: false,
      });
      expect(harness.toastAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          title: "Desktop notifications unavailable",
        }),
      );
    });

    await mounted.unmount();
  });
});

describe("AppSnapSettingsPanel", () => {
  it("owns the native state subscription and releases it on unmount", async () => {
    const unsubscribe = vi.fn();
    const guideUnsubscribe = vi.fn();
    const getState = vi.fn().mockResolvedValue(READY_STATE);
    const requestPermissions = vi.fn().mockResolvedValue(READY_STATE);
    const setEnabled = vi.fn().mockResolvedValue(READY_STATE);
    const checkShortcut = vi.fn().mockResolvedValue({ available: true, reason: null });
    const setShortcut = vi.fn().mockResolvedValue({
      state: READY_STATE,
      availability: { available: true, reason: null },
    });
    const onState = vi.fn(() => unsubscribe);
    const onPermissionGuideState = vi.fn(() => guideUnsubscribe);
    setDesktopBridge({
      appSnap: {
        getState,
        requestPermissions,
        setEnabled,
        checkShortcut,
        setShortcut,
        onState,
        onPermissionGuideState,
      },
    });

    const mounted = await render(<AppSnapActivityHarness />);
    await expect
      .element(mounted.getByText("Listening — press ⌥ left + ⌥ right to snap"))
      .toBeVisible();
    expect(onState).toHaveBeenCalledOnce();
    expect(onPermissionGuideState).toHaveBeenCalledOnce();

    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(getState).toHaveBeenCalledTimes(2));
    expect(requestPermissions).not.toHaveBeenCalled();

    await mounted.getByRole("button", { name: "Leave AppSnap" }).click();
    await expect
      .element(mounted.getByText("Listening — press ⌥ left + ⌥ right to snap"))
      .not.toBeInTheDocument();
    // Passive-effect cleanup lags the commit by a task; the focus below must
    // land after the window-return listener has actually detached.
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    expect(getState).toHaveBeenCalledTimes(2);
    await mounted.getByRole("button", { name: "Return to AppSnap" }).click();
    await expect
      .element(mounted.getByText("Listening — press ⌥ left + ⌥ right to snap"))
      .toBeVisible();
    expect(onState).toHaveBeenCalledOnce();
    expect(unsubscribe).not.toHaveBeenCalled();

    await mounted.getByLabelText("Enable AppSnap").click();
    await vi.waitFor(() => {
      expect(requestPermissions).toHaveBeenCalledOnce();
      expect(setEnabled).toHaveBeenCalledWith(true);
      expect(harness.updateSettings).toHaveBeenCalledWith({ enableAppSnap: true });
    });

    await mounted.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(guideUnsubscribe).toHaveBeenCalledOnce();
  });

  it("keeps AppSnap off when the helper cannot verify the running copy", async () => {
    let finish!: (state: DesktopAppSnapState) => void;
    const requestPermissions = vi.fn(
      () =>
        new Promise<DesktopAppSnapState>((resolve) => {
          finish = resolve;
        }),
    );
    const setEnabled = vi.fn().mockResolvedValue(READY_STATE);
    setDesktopBridge({
      appSnap: {
        getState: async () => ({ ...DENIED_STATE, enabled: false, status: "disabled" }),
        requestPermissions,
        setEnabled,
        onState: () => vi.fn(),
        onPermissionGuideState: () => vi.fn(),
      },
    });
    const mounted = await render(<AppSnapActivityHarness />);
    const toggle = mounted.getByLabelText("Enable AppSnap");
    await expect.element(toggle).toBeEnabled();
    await toggle.click();
    await expect.element(toggle).toBeDisabled();
    finish({
      ...DENIED_STATE,
      enabled: false,
      status: "error",
      permissionSetupErrorCode: "permission_setup_identity_mismatch",
      message: "Wrong app copy",
    });
    await expect.element(toggle).toBeEnabled();
    expect(setEnabled).not.toHaveBeenCalled();
    expect(harness.updateSettings).not.toHaveBeenCalled();
    requestPermissions.mockResolvedValueOnce(READY_STATE);
    await toggle.click();
    await vi.waitFor(() => expect(setEnabled).toHaveBeenCalledExactlyOnceWith(true));
    await mounted.unmount();
  });

  it("records two keys, checks availability, and saves the shortcut", async () => {
    const checkShortcut = vi.fn().mockResolvedValue({ available: true, reason: null });
    const nextState = {
      ...READY_STATE,
      shortcut: { kind: "key-chord", modifier: "option", key: "KeyS" } as const,
    };
    const setShortcut = vi.fn().mockResolvedValue({
      state: nextState,
      availability: { available: true, reason: null },
    });
    setDesktopBridge({
      appSnap: {
        getState: vi.fn().mockResolvedValue(READY_STATE),
        requestPermissions: vi.fn().mockResolvedValue(READY_STATE),
        setEnabled: vi.fn().mockResolvedValue(READY_STATE),
        checkShortcut,
        setShortcut,
        onState: vi.fn(() => vi.fn()),
        onPermissionGuideState: vi.fn(() => vi.fn()),
      },
    });

    const mounted = await render(<AppSnapActivityHarness />);
    await mounted.getByRole("button", { name: "Record AppSnap shortcut" }).click();
    const recorder = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Record AppSnap shortcut"]',
    );
    recorder?.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "AltLeft",
        key: "Alt",
        bubbles: true,
        cancelable: true,
      }),
    );
    recorder?.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyS",
        key: "s",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    await expect.element(mounted.getByText("Available — save to apply.")).toBeVisible();
    expect(checkShortcut).toHaveBeenCalledWith({
      kind: "key-chord",
      modifier: "option",
      key: "KeyS",
    });
    await mounted.getByRole("button", { name: "Save" }).click();
    await vi.waitFor(() => {
      expect(setShortcut).toHaveBeenCalledWith({
        kind: "key-chord",
        modifier: "option",
        key: "KeyS",
      });
      expect(harness.updateSettings).toHaveBeenCalledWith({
        appSnapShortcut: { kind: "key-chord", modifier: "option", key: "KeyS" },
      });
    });

    await mounted.unmount();
  });

  it("keeps a newer native permission state when the opening read returns late", async () => {
    let finishRead!: (state: DesktopAppSnapState) => void;
    const initial = new Promise<DesktopAppSnapState>((resolve) => {
      finishRead = resolve;
    });
    const onState = vi.fn((_listener: (state: DesktopAppSnapState) => void) => vi.fn());
    setDesktopBridge({
      appSnap: {
        getState: () => initial,
        onState,
        onPermissionGuideState: () => vi.fn(),
      },
    });
    const mounted = await render(<AppSnapActivityHarness />);
    await vi.waitFor(() => expect(onState).toHaveBeenCalledOnce());
    onState.mock.calls[0]![0](READY_STATE);
    await expect.element(mounted.getByText(/Listening — press/)).toBeVisible();
    finishRead(DENIED_STATE);
    await mounted.getByRole("button", { name: "Leave AppSnap" }).click();
    await mounted.getByRole("button", { name: "Return to AppSnap" }).click();
    await expect.element(mounted.getByText(/Listening — press/)).toBeVisible();
    await mounted.unmount();
  });

  it("walks through a denied permission with the guided flow", async () => {
    const pushedStateRef: { current: ((state: DesktopAppSnapState) => void) | null } = {
      current: null,
    };
    const openPermissionSettings = vi.fn().mockResolvedValue(true);
    const getState = vi.fn().mockResolvedValue(DENIED_STATE);
    const restartApp = vi.fn();
    const showPermissionGuide = vi.fn().mockResolvedValue(undefined);
    const hidePermissionGuide = vi.fn().mockResolvedValue(undefined);
    setDesktopBridge({
      systemVersion: "27.0.1",
      appSnap: {
        getState,
        requestPermissions: vi.fn().mockResolvedValue(DENIED_STATE),
        setEnabled: vi.fn().mockResolvedValue(DENIED_STATE),
        checkShortcut: vi.fn().mockResolvedValue({ available: true, reason: null }),
        setShortcut: vi.fn().mockResolvedValue({
          state: DENIED_STATE,
          availability: { available: true, reason: null },
        }),
        openPermissionSettings,
        restartApp,
        showPermissionGuide,
        hidePermissionGuide,
        onState: vi.fn((listener: (state: DesktopAppSnapState) => void) => {
          pushedStateRef.current = listener;
          return vi.fn();
        }),
        onPermissionGuideState: vi.fn(() => vi.fn()),
      },
    });

    const mounted = await render(<AppSnapActivityHarness />);
    await expect.element(mounted.getByText("Denied", { exact: true }).first()).toBeVisible();

    await mounted.getByLabelText("Enable AppSnap").click();
    await expect
      .element(mounted.getByRole("button", { name: "Open Input Monitoring settings" }))
      .toBeVisible();
    await expect
      .element(
        mounted
          .getByRole("list")
          .getByText(
            "Turn Synara (Dev) on in the list. If it’s missing, drag it from the floating guide or press Add and choose it from Applications.",
          ),
      )
      .toBeVisible();

    await vi.waitFor(() => {
      expect(openPermissionSettings).toHaveBeenCalledWith("input-monitoring");
      expect(showPermissionGuide).toHaveBeenCalledWith("input-monitoring");
    });

    await mounted.getByRole("button", { name: "Restart Synara (Dev)" }).click();
    await vi.waitFor(() => {
      expect(restartApp).toHaveBeenCalledOnce();
    });

    pushedStateRef.current?.({ ...DENIED_STATE, inputMonitoringPermission: "granted" });
    await vi.waitFor(() => {
      expect(harness.toastAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          title: "Permission granted",
          description: "Input Monitoring is ready for AppSnap.",
        }),
      );
      expect(hidePermissionGuide).toHaveBeenCalled();
      expect(
        mounted.getByRole("button", { name: "Open Input Monitoring settings" }),
      ).not.toBeInTheDocument();
    });

    // The page macOS 15 renamed, granted through the guide: the row and the
    // step name the page, while the toast that reports the grant names the
    // grant — "Screen & System Audio Recording is ready" would be a page title
    // in a sentence about a permission.
    pushedStateRef.current?.({
      ...DENIED_STATE,
      inputMonitoringPermission: "granted",
      screenRecordingPermission: "denied",
    });
    await mounted.getByRole("button", { name: "Grant" }).click();
    await expect
      .element(
        mounted.getByRole("button", { name: "Open Screen & System Audio Recording settings" }),
      )
      .toBeVisible();
    pushedStateRef.current?.({
      ...DENIED_STATE,
      inputMonitoringPermission: "granted",
      screenRecordingPermission: "granted",
    });
    await vi.waitFor(() => {
      expect(harness.toastAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          title: "Permission granted",
          description: "Screen Recording is ready for AppSnap.",
        }),
      );
    });

    // A recheck can finish after the native guide has already published a grant.
    getState.mockImplementationOnce(async () => {
      pushedStateRef.current?.(READY_STATE);
      return DENIED_STATE;
    });
    await mounted.getByRole("button", { name: "Recheck permissions" }).click();
    await expect
      .element(mounted.getByRole("button", { name: "Recheck permissions" }))
      .toBeEnabled();
    await expect
      .element(mounted.getByText("Denied", { exact: true }).first())
      .not.toBeInTheDocument();

    getState.mockResolvedValueOnce({
      ...DENIED_STATE,
      status: "error",
      message: "Helper unavailable",
    });
    await mounted.getByRole("button", { name: "Recheck permissions" }).click();
    await vi.waitFor(() =>
      expect(harness.toastAdd).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", description: "Helper unavailable" }),
      ),
    );
    await mounted.unmount();
  });

  it("closes the inline guide when the native coach is dismissed", async () => {
    const pushedGuideStateRef: {
      current: ((state: DesktopAppSnapPermissionGuideState) => void) | null;
    } = { current: null };
    const openPermissionSettings = vi.fn().mockResolvedValue(true);
    const showPermissionGuide = vi.fn().mockResolvedValue(undefined);
    const hidePermissionGuide = vi.fn().mockResolvedValue(undefined);
    setDesktopBridge({
      systemVersion: "27.0.1",
      appSnap: {
        getState: vi.fn().mockResolvedValue(DENIED_STATE),
        requestPermissions: vi.fn().mockResolvedValue(DENIED_STATE),
        setEnabled: vi.fn().mockResolvedValue(DENIED_STATE),
        checkShortcut: vi.fn().mockResolvedValue({ available: true, reason: null }),
        setShortcut: vi.fn().mockResolvedValue({
          state: DENIED_STATE,
          availability: { available: true, reason: null },
        }),
        openPermissionSettings,
        restartApp: vi.fn(),
        showPermissionGuide,
        hidePermissionGuide,
        onState: vi.fn(() => vi.fn()),
        onPermissionGuideState: vi.fn(
          (listener: (state: DesktopAppSnapPermissionGuideState) => void) => {
            pushedGuideStateRef.current = listener;
            return vi.fn();
          },
        ),
      },
    });

    const mounted = await render(<AppSnapActivityHarness />);
    await expect.element(mounted.getByText("Denied", { exact: true }).first()).toBeVisible();

    await mounted.getByRole("button", { name: "Grant" }).first().click();
    await expect
      .element(mounted.getByRole("button", { name: "Open Input Monitoring settings" }))
      .toBeVisible();

    await vi.waitFor(() => {
      expect(openPermissionSettings).toHaveBeenCalledWith("input-monitoring");
      expect(showPermissionGuide).toHaveBeenCalledWith("input-monitoring");
    });

    openPermissionSettings.mockResolvedValueOnce(false);
    await mounted.getByRole("button", { name: "Open Input Monitoring settings" }).click();
    await vi.waitFor(() =>
      expect(harness.toastAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          title: expect.stringContaining("Privacy & Security"),
        }),
      ),
    );
    pushedGuideStateRef.current?.("closed");
    await vi.waitFor(async () => {
      expect(hidePermissionGuide).toHaveBeenCalled();
      await expect.element(mounted.getByRole("button", { name: "Grant" }).first()).toBeVisible();
    });

    await mounted.getByRole("button", { name: "Grant" }).first().click();
    await expect.poll(() => showPermissionGuide.mock.calls.length).toBe(2);
    await mounted.getByRole("button", { name: "Leave AppSnap" }).click();
    await mounted.getByRole("button", { name: "Return to AppSnap" }).click();
    await expect
      .element(mounted.getByRole("button", { name: "Hide steps" }))
      .not.toBeInTheDocument();
    expect(showPermissionGuide).toHaveBeenCalledTimes(2);

    await mounted.unmount();
  });
});
