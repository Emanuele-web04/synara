import { beforeEach, expect, it } from "vitest";

import { useFeedbackDialogStore } from "./feedbackDialogStore";

beforeEach(() => {
  useFeedbackDialogStore.setState(useFeedbackDialogStore.getInitialState(), true);
});

it("opens and closes the feedback dialog without storing conversation context", () => {
  const { openDialog, openBugReport, setOpen } = useFeedbackDialogStore.getState();

  Reflect.apply(openDialog, undefined, [{ conversation: "synthetic context" }]);
  expect(useFeedbackDialogStore.getState()).toEqual({
    isOpen: true,
    initialCategory: null,
    openDialog,
    openBugReport,
    setOpen,
  });

  setOpen(false);
  expect(useFeedbackDialogStore.getState().isOpen).toBe(false);
});

it("preselects Bug for the shortcut and clears it when opening general feedback", () => {
  const { openBugReport, openDialog, setOpen } = useFeedbackDialogStore.getState();

  openBugReport();
  expect(useFeedbackDialogStore.getState()).toMatchObject({
    isOpen: true,
    initialCategory: "bug",
  });

  setOpen(false);
  openDialog();
  expect(useFeedbackDialogStore.getState()).toMatchObject({
    isOpen: true,
    initialCategory: null,
  });
});

it("clears the preselected category when the dialog closes", () => {
  const { openBugReport, setOpen } = useFeedbackDialogStore.getState();

  openBugReport();
  expect(useFeedbackDialogStore.getState().initialCategory).toBe("bug");

  // A closed dialog must not keep the category that opened it: with no path that
  // clears it, the next open inherits a stale "bug". The form's half-written draft
  // is kept on purpose (see FeedbackDialog's key) and is not part of this state.
  setOpen(false);
  expect(useFeedbackDialogStore.getState()).toMatchObject({
    isOpen: false,
    initialCategory: null,
  });
});
