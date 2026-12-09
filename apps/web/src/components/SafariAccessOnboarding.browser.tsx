import "../index.css";
import type { DesktopBridge, DesktopSafariAccessInfo } from "@synara/contracts";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { useAnnouncementSheetSlotStore } from "./announcementSheetSlot";
import { useOnboardingDialogStore } from "../onboarding/onboardingDialogStore";
import { SafariAccessOnboarding, SafariAccessSetupButton } from "./SafariAccessOnboarding";

const originalBridge = window.desktopBridge;
const SUPPORTED_INFO = {
  supported: true,
  appName: "Synara (Dev)",
  appPath: "/Applications/Synara (Dev).app",
} as const;
const defaultInfo = async (): Promise<DesktopSafariAccessInfo> => SUPPORTED_INFO;
const api = {
  getInfo: vi.fn(defaultInfo),
  openSettings: vi.fn(async () => true),
  revealApp: vi.fn(async () => true),
};

beforeEach(() => {
  useAnnouncementSheetSlotStore.setState(useAnnouncementSheetSlotStore.getInitialState(), true);
  useOnboardingDialogStore.setState({
    startupGateSettled: true,
    isOpen: false,
    betaWelcomePending: false,
  });
  vi.clearAllMocks();
  api.getInfo.mockImplementation(defaultInfo);
  api.openSettings.mockImplementation(async () => true);
  window.desktopBridge = { safariAccess: api } as unknown as DesktopBridge;
});
afterEach(() => {
  if (originalBridge) window.desktopBridge = originalBridge;
  else delete window.desktopBridge;
});

function Harness() {
  return (
    <>
      <SafariAccessOnboarding />
      <SafariAccessSetupButton />
    </>
  );
}

async function openSetup() {
  await page.getByRole("button", { name: "Safari import setup" }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
}

describe("Safari access setup", () => {
  it("never opens by itself at startup", async () => {
    await render(<Harness />);
    await vi.waitFor(() => expect(api.getInfo).toHaveBeenCalled());
    await expect.element(page.getByRole("button", { name: "Safari import setup" })).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(useAnnouncementSheetSlotStore.getState().owner).toBeNull();
  });

  it("opens from Settings despite a pending startup gate and an occupied slot", async () => {
    useOnboardingDialogStore.setState({ startupGateSettled: false });
    useAnnouncementSheetSlotStore.setState({ owner: "startup-surface", handedOff: false });
    await render(<Harness />);
    await openSetup();
    expect(useAnnouncementSheetSlotStore.getState().owner).toBe("startup-surface");
    await page.getByRole("button", { name: "Open System Settings" }).click();
    await expect.element(page.getByRole("status")).toHaveTextContent("quit and reopen");
    await page.getByRole("button", { name: "Not now", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(useAnnouncementSheetSlotStore.getState().owner).toBe("startup-surface");
    await openSetup();
  });

  it("shows the optional setup steps with the app's own name and path", async () => {
    await render(<Harness />);
    await openSetup();
    await expect.element(page.getByRole("dialog")).toHaveTextContent("It's optional");
    await expect.element(page.getByRole("dialog")).toHaveTextContent("broad macOS permission");
    await expect.element(page.getByRole("dialog")).toHaveTextContent("Synara (Dev)");
    await expect
      .element(page.getByRole("button", { name: "Show app in Finder" }))
      .toHaveAttribute("title", "/Applications/Synara (Dev).app");
    expect(api.openSettings).not.toHaveBeenCalled();
  });

  it("says access is on once Full Disk Access is granted", async () => {
    api.getInfo.mockResolvedValue({ ...SUPPORTED_INFO, fullDiskAccess: "granted" });
    await render(<Harness />);
    await openSetup();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toHaveTextContent("Full Disk Access is on for Synara (Dev).");
    await expect.element(dialog).toHaveTextContent("Saved logins › Import browser cookies");
    await expect.element(dialog).not.toHaveTextContent("Quit and reopen");
    await expect
      .element(page.getByRole("button", { name: "Show app in Finder" }))
      .not.toBeInTheDocument();
  });

  it.each(["denied", "unknown"] as const)(
    "keeps the setup steps when Full Disk Access is %s",
    async (fullDiskAccess) => {
      api.getInfo.mockResolvedValue({ ...SUPPORTED_INFO, fullDiskAccess });
      await render(<Harness />);
      await openSetup();
      const dialog = page.getByRole("dialog");
      await expect.element(dialog).toHaveTextContent("Quit and reopen Synara.");
      await expect.element(dialog).not.toHaveTextContent("Full Disk Access is on");
      await expect.element(page.getByRole("button", { name: "Show app in Finder" })).toBeVisible();
    },
  );

  it("reveals the app in Finder on request", async () => {
    await render(<Harness />);
    await openSetup();
    await page.getByRole("button", { name: "Show app in Finder" }).click();
    expect(api.revealApp).toHaveBeenCalledOnce();
    await expect.element(page.getByRole("status")).toHaveTextContent("selected in Finder");
  });

  it.each([false, "reject"])(
    "leaves manual settings and skip available after open failure %s",
    async (failure) => {
      if (failure === false) api.openSettings.mockResolvedValueOnce(false);
      else api.openSettings.mockRejectedValueOnce(new Error("private failure"));
      await render(<Harness />);
      await openSetup();
      await page.getByRole("button", { name: "Open System Settings" }).click();
      await expect.element(page.getByRole("status")).toHaveTextContent("Couldn't open");
      await expect.element(page.getByRole("status")).not.toHaveTextContent("private failure");
      await page.getByRole("button", { name: "Not now" }).click();
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    },
  );

  it.each(["web", "unavailable"])("offers no Safari setup on %s", async (mode) => {
    if (mode === "web") delete window.desktopBridge;
    else
      window.desktopBridge = {
        safariAccess: {
          ...api,
          getInfo: async () => {
            throw new Error("unavailable");
          },
        },
      } as unknown as DesktopBridge;
    await render(<Harness />);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Safari import setup" }))
      .not.toBeInTheDocument();
  });

  it("does not reopen for a late Settings response after skipping", async () => {
    let resolve!: (opened: boolean) => void;
    api.openSettings.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await render(<Harness />);
    await openSetup();
    await page.getByRole("button", { name: "Open System Settings" }).click();
    await page.getByRole("button", { name: "Not now" }).click();
    resolve(true);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(page.getByRole("status")).not.toBeInTheDocument();
  });
});
