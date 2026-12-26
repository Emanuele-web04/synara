// FILE: DevinProviderInstanceConfigFields.tsx
// Purpose: Devin-specific launch options in a secondary account's Runtime editor.
// Layer: Settings UI
// Exports: DevinProviderInstanceMainFields, DevinProviderInstanceAdvancedFields,
//          devinExecutionConfigPatch, parseDevinRefusalFallback

import type {
  DevinAgentType,
  DevinExecutionTarget,
  DevinPermissionMode,
  DevinProcessModel,
  DevinVerbosity,
} from "@synara/contracts";

import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";

import { SelectItem } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { DebouncedSettingTextInput } from "../DebouncedSettingTextInput";
import { SettingsSelectControl } from "../SettingControls";
import {
  readConfigBoolean,
  readConfigEnum,
  readConfigStringArray,
} from "./providerInstanceConfigValues";

type DevinInstanceFieldsProps = {
  readonly instanceId: string;
  readonly accountLabel: string;
  readonly config: unknown;
  readonly updateConfig: (patch: Record<string, unknown>) => void;
};

type DevinSelectOption<Value extends string> = {
  readonly value: Value;
  readonly label: string;
};

const DEVIN_EXECUTION_OPTIONS: ReadonlyArray<DevinSelectOption<DevinExecutionTarget>> = [
  { value: "local", label: "Local" },
  { value: "cloud", label: "Cloud" },
];
const DEVIN_PROCESS_MODEL_OPTIONS: ReadonlyArray<DevinSelectOption<DevinProcessModel>> = [
  { value: "in-process", label: "In process" },
  { value: "daemon", label: "Daemon" },
];
const DEVIN_AGENT_TYPE_OPTIONS: ReadonlyArray<DevinSelectOption<DevinAgentType>> = [
  { value: "default", label: "Default" },
  { value: "review", label: "Review" },
  { value: "codemap", label: "Codemap" },
  { value: "summarizer", label: "Summarizer" },
];
const DEVIN_PERMISSION_MODE_OPTIONS: ReadonlyArray<DevinSelectOption<DevinPermissionMode>> = [
  { value: "auto", label: "Auto" },
  { value: "accept-edits", label: "Accept edits" },
  { value: "smart", label: "Smart" },
  { value: "dangerous", label: "Dangerous" },
];
const DEVIN_VERBOSITY_OPTIONS: ReadonlyArray<DevinSelectOption<DevinVerbosity>> = [
  { value: "quiet", label: "Quiet" },
  { value: "compact", label: "Compact" },
  { value: "detailed", label: "Detailed" },
  { value: "verbose", label: "Verbose" },
];

const DEVIN_EXECUTION_VALUES = DEVIN_EXECUTION_OPTIONS.map((option) => option.value);
const DEVIN_PROCESS_MODEL_VALUES = DEVIN_PROCESS_MODEL_OPTIONS.map((option) => option.value);
const DEVIN_AGENT_TYPE_VALUES = DEVIN_AGENT_TYPE_OPTIONS.map((option) => option.value);
const DEVIN_PERMISSION_MODE_VALUES = DEVIN_PERMISSION_MODE_OPTIONS.map((option) => option.value);
const DEVIN_VERBOSITY_VALUES = DEVIN_VERBOSITY_OPTIONS.map((option) => option.value);

/**
 * Config write for the execution target. Cloud cannot honor any process model or the
 * local sandbox — the server rejects those combinations at spawn time — and both
 * controls are disabled while cloud is selected, so the same write clears them;
 * otherwise the account could never leave a combination its own editor cannot edit.
 * `undefined` drops the key when the settings next serialize.
 */
export function devinExecutionConfigPatch(
  execution: DevinExecutionTarget,
): Record<string, unknown> {
  return execution === "cloud"
    ? { execution, processModel: undefined, sandbox: undefined }
    : { execution };
}

function optionLabel<Value extends string>(
  options: ReadonlyArray<DevinSelectOption<Value>>,
  value: Value,
): string {
  return options.find((option) => option.value === value)?.label ?? value;
}

function DevinConfigSelect<Value extends string>(props: {
  readonly label: string;
  readonly accountLabel: string;
  readonly value: Value;
  readonly options: ReadonlyArray<DevinSelectOption<Value>>;
  readonly disabled?: boolean | undefined;
  readonly description?: string | undefined;
  readonly onChange: (value: Value) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="block">
      <span className="block text-ui-sm font-medium text-foreground">{props.label}</span>
      <SettingsSelectControl
        value={props.value}
        disabled={props.disabled ?? false}
        onValueChange={(next) => {
          const option = props.options.find((entry) => entry.value === next);
          if (option) props.onChange(option.value);
        }}
        ariaLabel={t("settings:for", { value0: props.label, value1: props.accountLabel })}
        triggerClassName="mt-1 min-h-8 w-full sm:min-h-7"
        valueContent={optionLabel(props.options, props.value)}
      >
        {props.options.map((option) => (
          <SelectItem hideIndicator key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SettingsSelectControl>
      {props.description ? (
        <span className="mt-1 block text-ui-sm text-muted-foreground">{props.description}</span>
      ) : null}
    </div>
  );
}

/** Comma-separated user input to the refusal-fallback model list the CLI expects. */
export function parseDevinRefusalFallback(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** Mainstream Devin launch choices: where sessions run and which local agent shape they use. */
export function DevinProviderInstanceMainFields(props: DevinInstanceFieldsProps) {
  const { t } = useTranslation();

  const execution = readConfigEnum(props.config, "execution", DEVIN_EXECUTION_VALUES) ?? "local";
  const configuredProcessModel = readConfigEnum(
    props.config,
    "processModel",
    DEVIN_PROCESS_MODEL_VALUES,
  );
  const configuredAgentType = readConfigEnum(props.config, "agentType", DEVIN_AGENT_TYPE_VALUES);
  const processModel = configuredProcessModel ?? "in-process";
  const agentType = configuredAgentType ?? "default";
  const sandbox = readConfigBoolean(props.config, "sandbox");
  const cloud = execution === "cloud";
  // Matches validateDevinAcpSpawnConfig: cloud rejects any process model, a non-default
  // agent type, and the sandbox at spawn time. The process model and sandbox cannot
  // conflict from this editor — switching to cloud clears them — but a hand-edited or
  // imported config can still carry one, and the agent type stays editable because
  // "default" is a valid cloud choice the user can pick to resolve it.
  const cloudConflict =
    configuredProcessModel !== undefined ||
    (configuredAgentType !== undefined && configuredAgentType !== "default") ||
    sandbox;

  return (
    <>
      <DevinConfigSelect
        label={t("settings:devinExecutionTarget")}
        accountLabel={props.accountLabel}
        value={execution}
        options={DEVIN_EXECUTION_OPTIONS}
        onChange={(execution) => props.updateConfig(devinExecutionConfigPatch(execution))}
      />
      <DevinConfigSelect
        label={t("settings:devinProcessModel")}
        accountLabel={props.accountLabel}
        value={processModel}
        options={DEVIN_PROCESS_MODEL_OPTIONS}
        disabled={cloud}
        description={cloud ? t("settings:devinLocalOnly") : undefined}
        onChange={(processModel) => props.updateConfig({ processModel })}
      />
      <DevinConfigSelect
        label={t("settings:devinAgentType")}
        accountLabel={props.accountLabel}
        value={agentType}
        options={DEVIN_AGENT_TYPE_OPTIONS}
        onChange={(agentType) => props.updateConfig({ agentType })}
      />
      <div className="block sm:col-span-2">
        <label className="flex items-center justify-between gap-3">
          <span className="text-ui-sm font-medium text-foreground">
            {t("settings:devinSandbox")}
          </span>
          <Switch
            checked={sandbox}
            disabled={cloud}
            onCheckedChange={(checked) => props.updateConfig({ sandbox: checked })}
            aria-label={t("settings:for", {
              value0: t("settings:devinSandbox"),
              value1: props.accountLabel,
            })}
          />
        </label>
        <span className="mt-1 block text-ui-sm text-muted-foreground">
          {cloud ? t("settings:devinLocalOnly") : t("settings:devinSandboxHelp")}
        </span>
      </div>
      {cloud ? (
        <span
          className={cn(
            "block text-ui-sm sm:col-span-2",
            cloudConflict ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {t("settings:devinCloudConflict")}
        </span>
      ) : null}
    </>
  );
}

/** Rarely changed Devin CLI details, kept inside the account editor's Advanced disclosure. */
export function DevinProviderInstanceAdvancedFields(props: DevinInstanceFieldsProps) {
  const { t } = useTranslation();
  const permissionMode =
    readConfigEnum(props.config, "permissionMode", DEVIN_PERMISSION_MODE_VALUES) ?? "auto";
  const verbosity = readConfigEnum(props.config, "verbosity", DEVIN_VERBOSITY_VALUES) ?? "compact";
  const refusalFallback = readConfigStringArray(props.config, "refusalFallback").join(", ");
  const refusalFallbackInputId = `provider-instance-${props.instanceId}-refusal-fallback`;

  return (
    <>
      <DevinConfigSelect
        label={t("settings:devinPermissionMode")}
        accountLabel={props.accountLabel}
        value={permissionMode}
        options={DEVIN_PERMISSION_MODE_OPTIONS}
        description={t("settings:devinPermissionHelp")}
        onChange={(permissionMode) => props.updateConfig({ permissionMode })}
      />
      <DevinConfigSelect
        label={t("settings:devinVerbosity")}
        accountLabel={props.accountLabel}
        value={verbosity}
        options={DEVIN_VERBOSITY_OPTIONS}
        onChange={(verbosity) => props.updateConfig({ verbosity })}
      />
      <div className="block sm:col-span-2">
        <label
          htmlFor={refusalFallbackInputId}
          className="block text-ui-sm font-medium text-foreground"
        >
          {t("settings:devinRefusalFallback")}
        </label>
        <DebouncedSettingTextInput
          id={refusalFallbackInputId}
          size="sm"
          variant="soft"
          className="mt-1"
          value={refusalFallback}
          onCommit={(value) =>
            props.updateConfig({ refusalFallback: parseDevinRefusalFallback(value) })
          }
          placeholder={t("settings:devinRefusalPlaceholder")}
          spellCheck={false}
        />
        <span className="mt-1 block text-ui-sm text-muted-foreground">
          {t("settings:devinRefusalHelp")}
        </span>
      </div>
    </>
  );
}
