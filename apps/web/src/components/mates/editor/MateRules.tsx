// FILE: MateRules.tsx
// Purpose: The Rules section of a mate's sheet (HoloBot's RulesSection). A rule is one exact
//          command the mate runs without asking, made by "Always allow for <mate>" on a command
//          approval in its chat or its tasks. The sheet lists them (the command in monospace)
//          and removes one: that command asks again. Hidden on hosts that predate rules.
// Layer: SynMate editor UI
// Exports: MateRules

import type { Mate } from "@synara/contracts";
import { useState } from "react";

import { useTranslation } from "~/i18n";
import { removeMateRule } from "~/mates/matesActions";

import { CapsuleButton, Field } from "../kit/controls";

export function MateRules({ mate }: { readonly mate: Mate }) {
  const { t } = useTranslation();
  const [removing, setRemoving] = useState<string | null>(null);
  const rules = mate.rules;
  if (rules === undefined) return null;
  const remove = (command: string) => {
    setRemoving(command);
    void removeMateRule(mate, command).finally(() => setRemoving(null));
  };

  return (
    <Field title={t("matesEditor:rules")} hint={t("matesEditor:rulesDescription")}>
      {rules.length === 0 ? (
        <p className="m-0 text-ui-sm text-muted-foreground">{t("matesEditor:rulesEmpty")}</p>
      ) : (
        <ul className="mate-sheet__crew">
          {rules.map((rule) => (
            <li key={`${rule.kind}:${rule.command}`} className="mate-sheet__crew-row">
              <code className="mate-sheet__rule mate-sheet__grow">{rule.command}</code>
              <CapsuleButton
                kind="ghost"
                small
                disabled={removing !== null}
                onClick={() => remove(rule.command)}
              >
                {t("matesEditor:ruleRemove")}
              </CapsuleButton>
            </li>
          ))}
        </ul>
      )}
    </Field>
  );
}
