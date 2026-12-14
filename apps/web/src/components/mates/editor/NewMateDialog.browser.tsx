import "../../../index.css";
import "../kit/holobot.css";
import "./mates.css";
import "./newMate.css";

import { MATE_TEMPLATES } from "@synara/shared/mates";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useMatesStore } from "~/mates/matesStore";
import { makeMate } from "~/mates/matesTestFixtures";

const api = vi.hoisted(() => ({ create: vi.fn() }));
const openMate = vi.hoisted(() => vi.fn());

vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  readNativeApi: () => ({ mates: api }),
}));
vi.mock("~/components/mates/matesNav", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/mates/matesNav")>()),
  useOpenMate: () => openMate,
}));
vi.mock("./useMateDefaultEngine", () => ({
  useMateDefaultEngine: () => ({ provider: "codex", model: "gpt-5-codex" }),
}));

import { NewMateDialog } from "./NewMateDialog";

const frontend = MATE_TEMPLATES.find((template) => template.name === "Frontend")!;
const onClose = vi.fn();

let client: QueryClient | null = null;
const dialog = () => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <NewMateDialog target={{ mode: "create", template: null }} mates={[]} onClose={onClose} />
    </QueryClientProvider>
  );
};
const nameField = () => page.getByRole("textbox", { name: "Name" });
const roleField = () => page.getByRole("textbox", { name: "Role" });
const instructionsField = () => page.getByRole("textbox", { name: "Instructions" });
const pickPreset = async (name: string) => {
  await page.getByRole("button", { name: "Use a preset" }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${name}`) }).click();
};

beforeEach(() => {
  api.create.mockReset();
  api.create.mockImplementation(async (input: { name: string }) => makeMate({ name: input.name }));
  openMate.mockReset();
  onClose.mockReset();
});
afterEach(() => {
  client?.clear();
  client = null;
  useMatesStore.setState(useMatesStore.getInitialState(), true);
});

describe("NewMateDialog", () => {
  it("opens blank on one screen with the name focused, and no preset picked", async () => {
    await render(dialog());
    await expect.element(nameField()).toHaveValue("");
    await expect.element(nameField()).toHaveFocus();
    await expect.element(roleField()).toHaveValue("");
    await expect.element(instructionsField()).toHaveValue("");
    await expect.element(page.getByRole("progressbar")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Use a preset" }).click();
    await expect
      .element(page.getByRole("menuitemradio", { name: /^Blank/ }))
      .toHaveAttribute("aria-checked", "true");
  });

  it("says a name is missing on Create and goes back to it", async () => {
    await render(dialog());
    await page.getByRole("button", { name: "Create mate" }).click();
    await expect.element(page.getByText("Give it a name to create it.")).toBeVisible();
    await expect.element(nameField()).toHaveAttribute("aria-invalid", "true");
    await expect.element(nameField()).toHaveFocus();
    expect(api.create).not.toHaveBeenCalled();
    await userEvent.keyboard("Pixel");
    await expect.element(page.getByText("Give it a name to create it.")).not.toBeInTheDocument();
  });

  it("creates a mate from scratch with exactly what was typed", async () => {
    await render(dialog());
    await nameField().fill("Pixel");
    await roleField().fill("Design QA");
    await instructionsField().fill("Compare every screen with the Paper file.");
    await page.getByRole("button", { name: "Create Pixel" }).click();
    await expect.poll(() => api.create.mock.calls).toHaveLength(1);
    expect(api.create.mock.calls[0]![0]).toMatchObject({
      name: "Pixel",
      role: "Design QA",
      instructions: "Compare every screen with the Paper file.",
      scope: { projects: "all", paths: [] },
      autonomy: "auto",
    });
    expect(onClose).toHaveBeenCalled();
    expect(openMate).toHaveBeenCalled();
  });

  it("fills a preset around what was typed, and Blank takes back only the preset's part", async () => {
    await render(dialog());
    await nameField().fill("Billing");
    await pickPreset("Frontend");
    await expect.element(nameField()).toHaveValue("Billing");
    await expect.element(roleField()).toHaveValue(frontend.role);
    await expect.element(instructionsField()).toHaveValue(frontend.instructions);

    await pickPreset("Blank");
    await expect.element(nameField()).toHaveValue("Billing");
    await expect.element(roleField()).toHaveValue("");
    await expect.element(instructionsField()).toHaveValue("");
  });

  it("creates from a preset without the preset's instructions once they are cleared", async () => {
    await render(dialog());
    await pickPreset("Frontend");
    await expect.element(nameField()).toHaveValue("Frontend");
    await instructionsField().fill("");
    await page.getByRole("button", { name: "Create Frontend" }).click();
    await expect.poll(() => api.create.mock.calls).toHaveLength(1);
    const input = api.create.mock.calls[0]![0];
    expect(input).toMatchObject({ name: "Frontend", role: frontend.role, autonomy: "auto" });
    expect(input).not.toHaveProperty("instructions");
  });
});
