// FILE: FeedbackDialog.tsx
// Purpose: Collects explicitly entered Synara feedback.
// Layer: Shared UI component
// Depends on: Feedback delivery logic and the shared dialog primitives.

import { FEEDBACK_DETAILS_MAX_LENGTH } from "@synara/contracts";
import { useEffect, useRef, useState } from "react";
import {
  FEEDBACK_CATEGORIES,
  prepareFeedback,
  submitFeedback,
  type FeedbackCategory,
  type FeedbackSubmission,
} from "../feedback";
import { Button } from "./ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "./ui/dialog";
import { Spinner } from "./ui/spinner";
import { Textarea } from "./ui/textarea";
import { toastManager } from "./ui/toast";
import { useTranslation } from "~/i18n";

export interface FeedbackDialogProps {
  open: boolean;
  initialCategory?: FeedbackCategory | null;
  onOpenChange: (open: boolean) => void;
}

export function FeedbackDialog({
  open,
  initialCategory = null,
  onOpenChange,
}: FeedbackDialogProps) {
  const { t } = useTranslation();

  const [isSending, setIsSending] = useState(false);
  const sending = useRef(false);
  const pending = useRef<FeedbackSubmission | null>(null);
  useEffect(() => {
    if (!open) pending.current = null;
  }, [open]);

  const handleSubmit = async (category: FeedbackCategory | null, details: string) => {
    if (sending.current) return;
    sending.current = true;
    setIsSending(true);
    try {
      if (pending.current?.category !== category || pending.current.details !== details) {
        pending.current = prepareFeedback(category, details);
      }
      await submitFeedback(pending.current);
      pending.current = null;
      onOpenChange(false);
      toastManager.add({
        type: "success",
        title: t("common:feedbackSent"),
        description: t("common:thanksForHelpingMakeSynaraBetter"),
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("common:couldNotSendFeedback"),
        description:
          error instanceof Error ? error.message : t("common:anUnexpectedDeliveryErrorOccurred"),
      });
    } finally {
      sending.current = false;
      setIsSending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!sending.current) onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-w-xl" showCloseButton={!isSending}>
        <FeedbackDialogForm
          key={initialCategory ?? "general"}
          initialCategory={initialCategory}
          isSending={isSending}
          onSubmit={handleSubmit}
        />
      </DialogPopup>
    </Dialog>
  );
}

function FeedbackDialogForm({
  initialCategory,
  isSending,
  onSubmit,
}: {
  initialCategory: FeedbackCategory | null;
  isSending: boolean;
  onSubmit: (category: FeedbackCategory | null, details: string) => Promise<void>;
}) {
  const { t } = useTranslation();

  const [category, setCategory] = useState(initialCategory);
  const [details, setDetails] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (isSending) return;
    const frame = window.requestAnimationFrame(() => textareaRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [isSending]);

  const canSubmit = details.trim().length > 0 && !isSending;

  return (
    <form
      className="flex max-h-[calc(100dvh-3rem)] min-h-0 flex-col gap-3 overflow-y-auto px-5 pb-5 [&>*]:shrink-0"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit) void onSubmit(category, details);
      }}
    >
      <DialogHeader className="gap-0 px-0 pt-5 pb-0">
        <DialogTitle>
          {category === "bug" ? t("workspace:reportABug") : t("common:shareFeedback")}
        </DialogTitle>
      </DialogHeader>
      <div
        role="group"
        className="flex flex-wrap gap-1.5"
        aria-label={t("common:feedbackCategory")}
      >
        {FEEDBACK_CATEGORIES.map((option) => {
          const selected = category === option.value;
          return (
            <Button
              key={option.value}
              type="button"
              variant={selected ? "secondary" : "outline"}
              size="sm"
              aria-pressed={selected}
              className="rounded-full px-3.5 font-normal"
              disabled={isSending}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setCategory(selected ? null : option.value)}
            >
              {option.label}
            </Button>
          );
        })}
      </div>

      <Textarea
        ref={textareaRef}
        value={details}
        maxLength={FEEDBACK_DETAILS_MAX_LENGTH}
        placeholder={
          category === "bug" ? t("common:bugReportPrompt") : t("common:shareDetailsRequired")
        }
        aria-label={t("common:feedbackDetails")}
        disabled={isSending}
        className="[&_[data-slot=textarea]]:max-h-[40dvh] [&_[data-slot=textarea]]:min-h-32 [&_[data-slot=textarea]]:resize-y"
        onChange={(event) => setDetails(event.target.value)}
      />

      <p className="text-ui leading-relaxed text-muted-foreground">
        {category === "bug"
          ? t("common:bugReportDisclosure")
          : t("common:feedbackSendsCategoryAndDetails")}
      </p>

      <Button type="submit" className="w-full" disabled={!canSubmit}>
        {isSending ? (
          <>
            <Spinner />
            {t("common:sending")}
          </>
        ) : category === "bug" ? (
          t("common:sendBugReport")
        ) : (
          t("common:submit")
        )}
      </Button>
    </form>
  );
}
