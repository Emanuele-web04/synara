// FILE: BotRules.tsx
// Purpose: The Rules section of a bot's sheet (HoloBot's RulesSection). A rule is one exact
//          command the bot runs without asking, made by "Always allow for <bot>" on a command
//          approval in its chat or its tasks. The sheet lists them (the command in monospace)
//          and removes one: that command asks again. Hidden on hosts that predate rules.
// Layer: SynBot editor UI
// Exports: BotRules

import type { Bot } from "@synara/contracts";
import { useState } from "react";

import { useTranslation } from "~/i18n";
import { removeBotRule } from "~/synbot/synbotActions";

import { CapsuleButton, Field } from "../kit/controls";

export function BotRules({ bot }: { readonly bot: Bot }) {
  const { t } = useTranslation();
  const [removing, setRemoving] = useState<string | null>(null);
  const rules = bot.rules;
  if (rules === undefined) return null;
  const remove = (command: string) => {
    setRemoving(command);
    void removeBotRule(bot, command).finally(() => setRemoving(null));
  };

  return (
    <Field title={t("synbotEditor:rules")} hint={t("synbotEditor:rulesDescription")}>
      {rules.length === 0 ? (
        <p className="m-0 text-ui-sm text-muted-foreground">{t("synbotEditor:rulesEmpty")}</p>
      ) : (
        <ul className="bot-sheet__crew">
          {rules.map((rule) => (
            <li key={`${rule.kind}:${rule.command}`} className="bot-sheet__crew-row">
              <code className="bot-sheet__rule bot-sheet__grow">{rule.command}</code>
              <CapsuleButton
                kind="ghost"
                small
                disabled={removing !== null}
                onClick={() => remove(rule.command)}
              >
                {t("synbotEditor:ruleRemove")}
              </CapsuleButton>
            </li>
          ))}
        </ul>
      )}
    </Field>
  );
}
