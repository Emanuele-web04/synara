// FILE: MateWatches.tsx
// Purpose: The Watches section of a mate's sheet (HoloBot's Watches). A watch is an automation
//          that runs in the mate's own chat (`targetThreadId === mate.threadId`); the mate makes
//          them with synara_create_automation when asked to keep an eye on something. The sheet
//          lists them with their schedule and next run, and removes one.
// Layer: SynMate editor UI
// Exports: MateWatches

import type { ThreadId } from "@synara/contracts";
import { useMemo } from "react";

import { useTranslation } from "~/i18n";
import { formatCadenceLong, formatNextRun } from "~/lib/automationForm";
import { useAutomations } from "~/routes/-automations.shared";

import { CapsuleButton, Field } from "../kit/controls";
import { mateWatches } from "./mateEditor.logic";

export function MateWatches({ threadId }: { readonly threadId: ThreadId }) {
  const { t } = useTranslation();
  const { data, deleteMutation } = useAutomations();
  const watches = useMemo(() => mateWatches(data.definitions, threadId), [data, threadId]);

  return (
    <Field title={t("matesEditor:watches")} hint={t("matesEditor:watchesDescription")}>
      {watches.length === 0 ? (
        <p className="m-0 text-ui-sm text-muted-foreground">{t("matesEditor:watchesEmpty")}</p>
      ) : (
        <ul className="mate-sheet__crew">
          {watches.map((watch) => (
            <li key={watch.id} className="mate-sheet__crew-row">
              <span className="mate-sheet__crew-text mate-sheet__grow">
                <span className="mate-sheet__crew-name">{watch.name}</span>
                <span className="m-0 text-ui-sm text-muted-foreground">
                  {watch.enabled
                    ? [formatCadenceLong(watch.schedule), formatNextRun(watch.nextRunAt)]
                        .filter(Boolean)
                        .join(" · ")
                    : t("matesEditor:watchPaused")}
                </span>
              </span>
              <CapsuleButton
                kind="ghost"
                small
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(watch)}
              >
                {t("matesEditor:watchRemove")}
              </CapsuleButton>
            </li>
          ))}
        </ul>
      )}
    </Field>
  );
}
