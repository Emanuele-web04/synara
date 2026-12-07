// FILE: ComposerModelPickerTraitRows.tsx
// Purpose: Footer of the composer model picker — one "<Trait> … <value> ›" row per control
//   the selected model exposes (thinking, context, effort, speed, agent).
// Layer: Chat composer presentation
// Depends on: composer trait resolution, the shared trait commit hook, and menu primitives.

import {
  type ProviderAgentDescriptor,
  type ProviderInstanceId,
  type ProviderKind,
  type ProviderModelDescriptor,
  type ThreadId,
} from "@synara/contracts";
import { useState, type ReactNode } from "react";

import type { FastModeNotice } from "~/lib/fastModeState";
import { cn } from "~/lib/utils";
import { type ProviderOptions } from "../../providerModelOptions";
import { MenuRadioGroup, MenuRadioItem, MenuSub, MenuSubTrigger } from "../ui/menu";
import { ComposerEffortSliderCard } from "./ComposerEffortSliderCard";
import { ComposerPickerMenuSubPopup } from "./ComposerPickerMenuPopup";
import { ComposerUltrafastMenu } from "./ComposerUltrafastMenu";
import { COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME } from "./composerPickerStyles";
import { devinPairingSidekicksForLead } from "@synara/shared/devinFusionPairing";

import {
  buildDevinPairingSelectionPatch,
  getComposerTraitSelection,
  planComposerEffortChange,
  resolveComposerTraitStatusLabel,
  showsComposerFastModeBadge,
  supportsComposerFastModeControl,
} from "./composerTraits";
import { defaultAgentForProvider, getAgentOptions, getSelectedAgentValue } from "./TraitsPicker";
import { useComposerTraitCommit } from "./useComposerTraitCommit";
import { useTranslation } from "~/i18n";

// Footer row "<Trait> ……… <value> ›" opening a radio submenu. Picking a value closes
// only the submenu, so the user can compose model + traits and then star the result.
export type ComposerEffortControl = "menu" | "slider";

function TraitRow(props: {
  label: string;
  valueLabel: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string; isDefault?: boolean }>;
  disabled?: boolean;
  onValueChange: (value: string) => void;
}) {
  const { t } = useTranslation();

  const [open, setOpen] = useState(false);
  return (
    <MenuSub open={open} onOpenChange={setOpen}>
      <MenuSubTrigger disabled={props.disabled ?? false}>
        <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
          <span className="truncate">{props.label}</span>
          <span className={cn("truncate", COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME)}>
            {props.valueLabel}
          </span>
        </span>
      </MenuSubTrigger>
      <ComposerPickerMenuSubPopup>
        <MenuRadioGroup
          value={props.value}
          onValueChange={(value) => {
            props.onValueChange(value);
            setOpen(false);
          }}
        >
          {props.options.map((option) => (
            <MenuRadioItem key={option.value} value={option.value} onClick={() => setOpen(false)}>
              {option.label}
              {option.isDefault ? t("chat:traitsPicker_defaultSuffix") : ""}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </ComposerPickerMenuSubPopup>
    </MenuSub>
  );
}

export function ComposerModelPickerTraitRows(props: {
  provider: ProviderKind;
  providerInstanceId?: ProviderInstanceId | null | undefined;
  threadId: ThreadId;
  model: string;
  runtimeModel: ProviderModelDescriptor | undefined;
  runtimeAgents: ReadonlyArray<ProviderAgentDescriptor> | null | undefined;
  modelOptions: ProviderOptions | undefined;
  prompt: string;
  onPromptChange: (prompt: string) => void;
  // "slider" uses the stepped effort card and its binary Fast toggle.
  effortControl: ComposerEffortControl;
  fastModeNotice?: FastModeNotice | null | undefined;
}) {
  const { t } = useTranslation();

  const { provider, threadId, model, modelOptions, prompt } = props;
  const selection = getComposerTraitSelection(
    provider,
    model,
    prompt,
    modelOptions,
    props.runtimeModel,
    t,
  );
  const commitTrait = useComposerTraitCommit({
    threadId,
    provider,
    providerInstanceId: props.providerInstanceId,
    model,
    modelOptions,
  });
  const agentOptions = getAgentOptions(provider, props.runtimeAgents);
  const defaultAgent = defaultAgentForProvider(provider);
  const selectedAgent = getSelectedAgentValue(provider, modelOptions) ?? defaultAgent ?? "";
  const contextWindowTraitId = selection.contextWindowDescriptor?.id ?? "contextWindow";
  const contextWindowValue = selection.contextWindow ?? selection.defaultContextWindow ?? "";

  const usesEffortSlider =
    props.effortControl === "slider" && selection.effortLevels.length > 0 && !selection.pairing;
  // Only a requested fast mode can be refused; otherwise there is nothing to explain.
  const fastModeNotice = showsComposerFastModeBadge(selection) ? props.fastModeNotice : null;

  const rows: ReactNode[] = [];
  if (selection.pairing && selection.pairingSelection) {
    const pairing = selection.pairing;
    const current = selection.pairingSelection;
    const commitPairing = (axis: "lead" | "sidekick" | "thoughtLevel" | "speed", value: string) => {
      const patch = buildDevinPairingSelectionPatch({
        pairing,
        selection,
        ...(axis === "lead" ? { lead: value } : {}),
        ...(axis === "sidekick" ? { sidekick: value } : {}),
        ...(axis === "thoughtLevel" ? { thoughtLevel: value } : {}),
        ...(axis === "speed" ? { speed: value } : {}),
      });
      if (patch) commitTrait(patch);
    };
    rows.push(
      <TraitRow
        key="pairing-lead"
        label={t("chat:traitsPicker_lead")}
        value={current.parts.lead}
        valueLabel={
          pairing.leads.find((option) => option.value === current.parts.lead)?.label ??
          current.parts.lead
        }
        options={pairing.leads}
        onValueChange={(value) => commitPairing("lead", value)}
      />,
    );
    rows.push(
      <TraitRow
        key="pairing-sidekick"
        label={t("chat:traitsPicker_sidekick")}
        value={current.parts.sidekick}
        valueLabel={
          pairing.sidekicks.find((option) => option.value === current.parts.sidekick)?.label ??
          current.parts.sidekick
        }
        options={devinPairingSidekicksForLead(pairing, current.parts.lead)}
        onValueChange={(value) => commitPairing("sidekick", value)}
      />,
    );
    rows.push(
      <TraitRow
        key="pairing-thought-level"
        label={t("chat:traitsPicker_effort")}
        value={selection.pairingThoughtLevel ?? ""}
        valueLabel={
          selection.effortLevels.find((option) => option.value === selection.pairingThoughtLevel)
            ?.label ??
          selection.pairingThoughtLevel ??
          ""
        }
        options={selection.effortLevels.map((option) => ({
          value: option.value,
          label: option.label,
          isDefault: option.value === selection.defaultEffort,
        }))}
        onValueChange={(value) => commitPairing("thoughtLevel", value)}
      />,
    );
    rows.push(
      <TraitRow
        key="pairing-speed"
        label={t("chat:traitsPicker_speed")}
        value={selection.pairingSpeed ?? ""}
        valueLabel={
          selection.pairingSpeedLevels.find((option) => option.value === selection.pairingSpeed)
            ?.label ??
          selection.pairingSpeed ??
          ""
        }
        options={selection.pairingSpeedLevels.map((option) => ({
          value: option.value,
          label: option.label,
          ...(option.isDefault === true ? { isDefault: true } : {}),
        }))}
        onValueChange={(value) => commitPairing("speed", value)}
      />,
    );
  }
  if (!selection.pairing && selection.thinkingEnabled !== null) {
    rows.push(
      <TraitRow
        key="thinking"
        label={t("chat:timeline_thinking")}
        value={selection.thinkingEnabled ? "on" : "off"}
        valueLabel={
          selection.thinkingEnabled
            ? t("automation:modelEffort_thinkingOn")
            : t("automation:traitsPicker_off")
        }
        options={[
          { value: "on", label: t("automation:modelEffort_thinkingOn"), isDefault: true },
          { value: "off", label: t("automation:traitsPicker_off") },
        ]}
        onValueChange={(value) => commitTrait({ thinking: value === "on" })}
      />,
    );
  }
  if (!selection.pairing && selection.contextWindowOptions.length > 1) {
    rows.push(
      <TraitRow
        key="context"
        label={selection.contextWindowDescriptor?.label ?? t("chat:traitsPicker_context")}
        value={contextWindowValue}
        valueLabel={
          selection.contextWindowOptions.find((option) => option.value === contextWindowValue)
            ?.label ?? contextWindowValue
        }
        options={selection.contextWindowOptions.map((option) => ({
          value: option.value,
          label: option.label,
          isDefault: option.value === selection.defaultContextWindow,
        }))}
        onValueChange={(value) => commitTrait({ [contextWindowTraitId]: value })}
      />,
    );
  }
  if (!selection.pairing && selection.effortLevels.length > 0 && !usesEffortSlider) {
    rows.push(
      <TraitRow
        key="effort"
        label={
          provider === "opencode" ? t("chat:traitsPicker_variant") : t("chat:traitsPicker_effort")
        }
        value={selection.effort ?? ""}
        valueLabel={resolveComposerTraitStatusLabel(selection, t) ?? ""}
        // Ultrathink is pinned by the prompt; the ladder is read-only until it is removed.
        disabled={selection.ultrathinkPromptControlled}
        options={selection.effortLevels.map((option) => ({
          value: option.value,
          label: option.label,
          isDefault: option.value === selection.defaultEffort,
        }))}
        onValueChange={(value) => {
          const plan = planComposerEffortChange({ provider, selection, prompt, value });
          if (!plan) return;
          if (plan.kind === "prompt") {
            props.onPromptChange(plan.prompt);
            return;
          }
          commitTrait(plan.patch);
        }}
      />,
    );
  }
  if (!selection.pairing && selection.supportsUltrafastMode && !usesEffortSlider) {
    rows.push(
      <ComposerUltrafastMenu
        key="speed"
        selection={selection}
        runtimeModel={props.runtimeModel}
        onChange={commitTrait}
      />,
    );
  } else if (
    !selection.pairing &&
    supportsComposerFastModeControl(selection) &&
    !usesEffortSlider
  ) {
    rows.push(
      <TraitRow
        key="speed"
        label={t("chat:traitsPicker_speed")}
        value={selection.fastModeEnabled ? "on" : "off"}
        valueLabel={
          selection.fastModeEnabled
            ? (fastModeNotice?.label ?? t("chat:traitsPicker_fast"))
            : t("chat:standard")
        }
        options={[
          { value: "off", label: t("chat:standard"), isDefault: true },
          { value: "on", label: t("chat:traitsPicker_fast") },
        ]}
        onValueChange={(value) => commitTrait({ fastMode: value === "on" })}
      />,
    );
  }
  if (agentOptions.length > 0 && defaultAgent !== null) {
    rows.push(
      <TraitRow
        key="agent"
        label={t("chat:traitsPicker_agent")}
        value={selectedAgent}
        valueLabel={
          agentOptions.find((agent) => agent.name === selectedAgent)?.displayName ?? selectedAgent
        }
        options={agentOptions.map((agent) => ({
          value: agent.name,
          label: agent.displayName,
          isDefault: agent.name === defaultAgent,
        }))}
        onValueChange={(value) => {
          if (!value) return;
          commitTrait({ agent: value === defaultAgent ? undefined : value });
        }}
      />,
    );
  }

  if (rows.length === 0 && !usesEffortSlider) return null;
  return (
    <div className="flex flex-col gap-px border-t border-border p-1">
      {usesEffortSlider ? (
        <ComposerEffortSliderCard
          provider={provider}
          providerInstanceId={props.providerInstanceId}
          threadId={threadId}
          model={model}
          runtimeModel={props.runtimeModel}
          modelOptions={modelOptions}
          prompt={prompt}
          onPromptChange={props.onPromptChange}
          fastModeNotice={fastModeNotice}
        />
      ) : null}
      {rows}
      {fastModeNotice ? (
        <div className="px-2 pt-1 pb-1.5 text-[var(--color-text-foreground-tertiary)] text-ui-sm leading-snug">
          {fastModeNotice.detail}
        </div>
      ) : null}
    </div>
  );
}
