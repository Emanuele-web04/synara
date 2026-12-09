import "../../../index.css";

import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { useMatesStore } from "../../../mates/matesStore";
import { useOnboardingDialogStore } from "../../../onboarding/onboardingDialogStore";
import { useAnnouncementSheetSlotStore } from "../../announcementSheetSlot";
import { useMateEditor } from "../editor/mateEditorStore";
import { MATES_INTRO_STORAGE_KEY, MatesIntro } from "./MatesIntro";

const TITLE = "Say hi to your mates";
type Mates = ReturnType<typeof useMatesStore.getState>["data"]["mates"];
const seen = () => JSON.parse(localStorage.getItem(MATES_INTRO_STORAGE_KEY) ?? "null");

function loadMates(kinds: ReadonlyArray<"main" | "mate">) {
  const initial = useMatesStore.getInitialState();
  useMatesStore.setState({
    status: "ready",
    data: {
      ...initial.data,
      mates: kinds.map((kind, index) => ({ id: `mate-${index}`, kind })) as unknown as Mates,
    },
  });
}

describe("MatesIntro", () => {
  beforeEach(() => {
    localStorage.removeItem(MATES_INTRO_STORAGE_KEY);
    useMatesStore.setState(useMatesStore.getInitialState(), true);
    useMateEditor.setState(useMateEditor.getInitialState(), true);
    useOnboardingDialogStore.setState({ isOpen: false, startupGateSettled: true });
    useAnnouncementSheetSlotStore.setState(useAnnouncementSheetSlotStore.getInitialState(), true);
  });
  afterEach(async () => {
    await cleanup();
    localStorage.removeItem(MATES_INTRO_STORAGE_KEY);
    useMatesStore.setState(useMatesStore.getInitialState(), true);
    useMateEditor.setState(useMateEditor.getInitialState(), true);
    useOnboardingDialogStore.setState(useOnboardingDialogStore.getInitialState(), true);
    useAnnouncementSheetSlotStore.setState(useAnnouncementSheetSlotStore.getInitialState(), true);
  });

  it("greets a user who has only SynMate with a happy SynMate among idle mates, and opens the editor", async () => {
    loadMates(["main"]);
    await render(<MatesIntro />);
    const sheet = page.getByRole("dialog", { name: TITLE });
    await expect.element(sheet).toBeVisible();

    const hero = document.querySelector('[data-testid="mates-intro-hero"]');
    expect(hero?.querySelectorAll('.hb-mate[data-mood="happy"]')).toHaveLength(1);
    expect(hero?.querySelectorAll('.hb-mate[data-mood="idle"]')).toHaveLength(6);
    expect(hero?.querySelectorAll(".hb-mate__smile")).toHaveLength(2);

    await sheet.getByRole("button", { name: "Create your first mate" }).click();
    expect(useMateEditor.getState().open).toBe(true);
    expect(seen()).toEqual({ seen: true });
    await expect.element(sheet).not.toBeInTheDocument();
  });

  it("closes for good on Not now", async () => {
    loadMates(["main"]);
    await render(<MatesIntro />);
    await page.getByRole("button", { name: "Not now" }).click();
    expect(useMateEditor.getState().open).toBe(false);
    expect(seen()).toEqual({ seen: true });
    await expect.element(page.getByRole("dialog", { name: TITLE })).not.toBeInTheDocument();
  });

  it("waits for a mate editor that is already open, then shows", async () => {
    loadMates(["main"]);
    useMateEditor.getState().openCreate();
    await render(<MatesIntro />);
    await expect.element(page.getByRole("dialog", { name: TITLE })).not.toBeInTheDocument();
    expect(seen()).toBeNull();

    useMateEditor.getState().close();
    await expect.element(page.getByRole("dialog", { name: TITLE })).toBeVisible();
  });

  it("never opens for a user who already made mates", async () => {
    loadMates(["main", "mate"]);
    await render(<MatesIntro />);
    await expect.poll(seen).toEqual({ seen: true });
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });
});
