import { readExecutionContext } from "~/lib/hosts/executionContext";
import type { AutomationFormState } from "~/lib/automationForm";
import {
  portableAutomationDraft,
  prepareWorkspaceAutomation,
} from "~/lib/hosts/automationWorkspace";
import { readWorkspaceFrame, workspaceRoute } from "~/lib/hosts/workspaceFrame";
import { readWorkspaceSessions } from "~/lib/hosts/workspaceSessions";
import { ComputerPicker, useWorkspaceComputers } from "../hosts/ComputerPicker";
import { toastManager } from "../ui/toast";

/**
 * Resolves the route that recreates the automation draft on computer `id`.
 * Throws a user-facing message when that computer cannot take it. Module-level
 * so the component's try/catch holds no `throw` (React Compiler cannot lower one).
 */
function resolveAutomationPath(
  form: AutomationFormState,
  id: string,
  localId: string,
  frame: ReturnType<typeof readWorkspaceFrame>,
): string {
  const draft = portableAutomationDraft(form);
  if (id === localId) {
    const prepare = frame ? frame.controller.prepareAutomation : prepareWorkspaceAutomation;
    if (!prepare) throw new Error("Update this computer to create automations here.");
    return prepare(draft);
  }
  const session = (frame?.controller.sessions ?? readWorkspaceSessions)().find(
    (entry) => entry.host.executionScope.environmentId === id,
  );
  if (
    session?.error ||
    session?.summary?.state !== "open" ||
    !session.navigation?.prepareAutomation
  )
    throw new Error("Connect this computer before creating an automation.");
  return workspaceRoute(id, session.navigation.prepareAutomation(draft));
}

export function AutomationComputerPicker({
  form,
  disabled,
  onMoved,
}: {
  readonly form: AutomationFormState;
  readonly disabled: boolean;
  readonly onMoved: () => void;
}) {
  const { computers, currentId, localId, navigate } = useWorkspaceComputers();
  const context = readExecutionContext();
  if (context?.controller.capabilities.remoteConnections !== true)
    return <span>{context?.execution.label ?? "This computer"}</span>;
  const select = (id: string) => {
    if (disabled || id === currentId) return;
    const frame = readWorkspaceFrame();
    try {
      const path = resolveAutomationPath(form, id, localId, frame);
      onMoved();
      navigate(path);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not select computer",
        description: error instanceof Error ? error.message : "Try again.",
      });
    }
  };
  return (
    <ComputerPicker
      computers={computers}
      value={currentId}
      disabled={disabled}
      purpose="Run on"
      onChange={select}
      onManage={() => navigate("/settings?section=connections")}
    />
  );
}
