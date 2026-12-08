// FILE: BotWatches.tsx
// Purpose: The Watches section of a bot's sheet (HoloBot's Watches). A watch is an automation
//          that runs in the bot's own chat (`targetThreadId === bot.threadId`); the bot makes
//          them with synara_create_automation when asked to keep an eye on something. The sheet
//          lists them with their schedule and next run, and removes one.
// Layer: SynBot editor UI
// Exports: BotWatches

import type { ThreadId } from "@synara/contracts";
import { useMemo } from "react";

import { useTranslation } from "~/i18n";
import { formatCadenceLong, formatNextRun } from "~/lib/automationForm";
import { useAutomations } from "~/routes/-automations.shared";

import { CapsuleButton, Field } from "../kit/controls";
import { botWatches } from "./botEditor.logic";

export function BotWatches({ threadId }: { readonly threadId: ThreadId }) {
  const { t } = useTranslation();
  const { data, deleteMutation } = useAutomations();
  const watches = useMemo(() => botWatches(data.definitions, threadId), [data, threadId]);

  return (
    <Field title={t("synbotEditor:watches")} hint={t("synbotEditor:watchesDescription")}>
      {watches.length === 0 ? (
        <p className="m-0 text-ui-sm text-muted-foreground">{t("synbotEditor:watchesEmpty")}</p>
      ) : (
        <ul className="bot-sheet__crew">
          {watches.map((watch) => (
            <li key={watch.id} className="bot-sheet__crew-row">
              <span className="bot-sheet__crew-text bot-sheet__grow">
                <span className="bot-sheet__crew-name">{watch.name}</span>
                <span className="m-0 text-ui-sm text-muted-foreground">
                  {watch.enabled
                    ? [formatCadenceLong(watch.schedule), formatNextRun(watch.nextRunAt)]
                        .filter(Boolean)
                        .join(" · ")
                    : t("synbotEditor:watchPaused")}
                </span>
              </span>
              <CapsuleButton
                kind="ghost"
                small
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(watch)}
              >
                {t("synbotEditor:watchRemove")}
              </CapsuleButton>
            </li>
          ))}
        </ul>
      )}
    </Field>
  );
}
