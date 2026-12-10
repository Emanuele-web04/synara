// FILE: useCardAnswer.ts
// Purpose: Answers a SynMate choice card through mates.cardAction: one answer at a time, the
//          chosen option kept until the card's resolution arrives, a toast when it fails. Shared
//          by the choice card and the hand-off line's Start / Not now (a hand-off without a
//          Start card passes null and never answers).
// Layer: SynMate thread UI hook
// Exports: useCardAnswer

import type { MateCard, ThreadId } from "@synara/contracts";
import { useState } from "react";

import { useTranslation } from "~/i18n";
import { readNativeApi } from "~/nativeApi";

import { toastMatesError } from "../matesErrors";

export function useCardAnswer(card: MateCard | null, threadId: ThreadId | null) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<string | null>(null);
  const [answered, setAnswered] = useState<{ optionId: string; label: string } | null>(null);
  const answer = (optionId: string, label: string) => {
    const api = readNativeApi();
    if (!api || !card || !threadId || pending !== null) return;
    setPending(optionId);
    void api.mates
      .cardAction({ threadId, cardId: card.id, optionId })
      .then(() => setAnswered({ optionId, label }))
      .catch((error: unknown) => toastMatesError(t("mates:answerFailed"), error))
      .finally(() => setPending(null));
  };
  return { pending, answered, answer };
}
