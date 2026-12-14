import { MODEL_OPTIONS_BY_PROVIDER, ThreadId, type ProviderKind } from "@synara/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { AppSettingsSchema, getProviderInstanceOptions } from "~/appSettings";
import { useKanbanTaskComposerDiscovery } from "./useKanbanTaskComposerDiscovery";

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: () => ({ data: undefined, isLoading: false, isFetching: false }),
}));

function renderChoices(
  disabledProviders: ProviderKind[],
  kind: "slash-model" | "slash-command" = "slash-model",
) {
  const settings = AppSettingsSchema.makeUnsafe({ disabledProviders });
  function Choices() {
    const { composerMenuItems } = useKanbanTaskComposerDiscovery({
      composerTrigger: { kind, query: "", rangeStart: 0, rangeEnd: 1 },
      selectedProvider: "codex",
      selectedProviderInstanceId: "codex",
      modelOptionsByProvider: MODEL_OPTIONS_BY_PROVIDER,
      modelOptionsByProviderInstance: {
        codex: [{ slug: "saved-codex-model", name: "Saved Codex model" }],
        claudeAgent: [{ slug: "saved-claude-model", name: "Saved Claude model" }],
      },
      providerInstances: getProviderInstanceOptions(settings),
      selectedRuntimeAgents: [],
      selectedProjectCwd: null,
      serverCwd: null,
      serverHomeDir: null,
      scratchThreadId: ThreadId.makeUnsafe("kanban-provider-visibility"),
      providerOptionsForDispatch: undefined,
      hiddenProviders: [],
      providerOrder: settings.providerOrder,
      piAgentDir: null,
      ompAgentDir: null,
    });
    return (
      <ul>
        {composerMenuItems.map((item) => (
          <li key={item.id}>{item.label}</li>
        ))}
      </ul>
    );
  }
  return renderToStaticMarkup(<Choices />);
}

it("hides cached models of a disabled provider in Kanban autocomplete, including the selected provider", () => {
  const disabled = renderChoices(["codex"]);
  expect(disabled.includes("Saved Codex model")).toBe(false);
  expect(disabled.includes("Saved Claude model")).toBe(true);
  expect(renderChoices([]).includes("Saved Codex model")).toBe(true);
});

it("limits Kanban app commands to the actions supported by its editor", () => {
  const commands = Array.from(
    renderChoices([], "slash-command").matchAll(/<li>([^<]+)<\/li>/g),
    (match) => match[1],
  );
  expect(commands.toSorted()).toEqual(["/clear", "/default", "/plan"]);
});
