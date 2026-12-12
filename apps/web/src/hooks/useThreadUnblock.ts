// FILE: useThreadUnblock.ts
// Purpose: Review one unconfirmed request in the open chat.
// Layer: Web chat recovery hook

import type { ProviderDeliveryBlockingEvidence, ThreadId } from "@synara/contracts";
import { isProviderDeliveryBlockDetail } from "@synara/shared/providerDeliveryBlock";
import { useEffect, useState } from "react";

import {
  isProviderDeliveryReconciliationConflict,
  readThreadDelivery,
  unblockThreadFromClient,
} from "../lib/threadUnblock";
import { readNativeApi } from "../nativeApi";
import { useStore } from "../store";
import { getThreadFromState } from "../threadDerivation";
import { retryThreadDetailSync } from "../threadDetailSyncRetry";
import { useTranslation } from "~/i18n";

export type DeliveryNotice = { message: string; onCheck?: () => void };

type Review = {
  threadId: ThreadId;
  detail: string;
  updatedAt: string | undefined;
  notice: DeliveryNotice;
  unblockThread?: () => void;
  unblocking?: boolean;
};

export function useThreadUnblock(input: {
  threadId: ThreadId | null;
  detail: string | null;
  updatedAt: string | undefined;
}) {
  const { t, formatLocale } = useTranslation();
  const { threadId, detail, updatedAt } = input;
  const [review, setReview] = useState<Review | null>(null);

  useEffect(() => {
    if (!threadId || !detail || !isProviderDeliveryBlockDetail(detail)) return;
    const target = { threadId, detail, updatedAt };
    let active = true;
    let busy = false;
    const current = () => {
      const thread = getThreadFromState(useStore.getState(), threadId);
      return active && thread?.error === detail && thread.session?.updatedAt === updatedAt;
    };
    const offerCheck = (message: string) => {
      busy = false;
      if (current()) setReview({ ...target, notice: { message, onCheck: check } });
    };

    const setAside = async (row: ProviderDeliveryBlockingEvidence, notice: DeliveryNotice) => {
      if (busy || !current()) return;
      const api = readNativeApi();
      if (!api) return offerCheck(t("common:notConnectedToTheSynaraServer"));
      busy = true;
      setReview({ ...target, notice, unblocking: true });
      try {
        await unblockThreadFromClient(api.orchestration, threadId, row);
      } catch (error) {
        if (!isProviderDeliveryReconciliationConflict(error)) {
          const code = typeof error === "object" && error && "code" in error && error.code;
          const needsStop =
            code === "PROVIDER_DELIVERY_STOP_REQUIRED" ||
            code === "PROVIDER_DELIVERY_STOP_UNCONFIRMED";
          return offerCheck(t(needsStop ? "chat:deliveryStop" : "chat:deliveryCheckFailed"));
        }
      }
      // A concurrent decision can expose another request, even with the same text.
      busy = false;
      await check();
    };

    async function check(): Promise<void> {
      if (busy || !current()) return;
      const api = readNativeApi();
      if (!api) return offerCheck(t("common:notConnectedToTheSynaraServer"));
      busy = true;
      try {
        const row = await readThreadDelivery(api.orchestration, target.threadId, target.detail);
        if (!current()) return;
        if (!row || row === "changed") {
          await retryThreadDetailSync(target.threadId);
          if (!current()) return;
          if (row === "changed") return offerCheck(t("chat:deliveryChanged"));
          useStore.getState().setError(target.threadId, null);
          return;
        }
        if (row.canSetAside !== true) return offerCheck(t("chat:deliveryUpdate"));
        const notice = {
          message: t(
            row.state === "uncertain" ? "chat:deliveryReview" : "chat:deliveryNotCompleted",
            { time: new Date(row.occurredAt).toLocaleString(formatLocale) },
          ),
        };
        busy = false;
        setReview({ ...target, notice, unblockThread: () => void setAside(row, notice) });
      } catch {
        offerCheck(t("chat:deliveryCheckFailed"));
      }
    }

    void check();
    return () => {
      active = false;
    };
  }, [threadId, detail, updatedAt, formatLocale, t]);

  return review?.threadId === threadId && review.detail === detail && review.updatedAt === updatedAt
    ? review
    : null;
}
