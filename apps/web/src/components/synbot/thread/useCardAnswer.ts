// FILE: useCardAnswer.ts
// Purpose: Answers a SynBot choice card through bots.cardAction: one answer at a time, the
//          chosen option kept until the card's resolution arrives, a toast when it fails. Shared
//          by the choice card and the hand-off line's Start / Not now (a hand-off without a
//          Start card passes null and never answers).
// Layer: SynBot thread UI hook
// Exports: useCardAnswer

import type { BotCard, ThreadId } from "@synara/contracts";
import { useState } from "react";

import { useTranslation } from "~/i18n";
import { readNativeApi } from "~/nativeApi";

import { toastSynbotError } from "../synbotErrors";

export function useCardAnswer(card: BotCard | null, threadId: ThreadId | null) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<string | null>(null);
  const [answered, setAnswered] = useState<{ optionId: string; label: string } | null>(null);
  const answer = (optionId: string, label: string) => {
    const api = readNativeApi();
    if (!api || !card || !threadId || pending !== null) return;
    setPending(optionId);
    void api.bots
      .cardAction({ threadId, cardId: card.id, optionId })
      .then(() => setAnswered({ optionId, label }))
      .catch((error: unknown) => toastSynbotError(t("synbot:answerFailed"), error))
      .finally(() => setPending(null));
  };
  return { pending, answered, answer };
}
