export const APP_TOUR_ANCHOR_ATTRIBUTE = "data-app-tour";

export type AppTourStepId = "newThread" | "activity" | "tasks" | "inbox" | "pullRequests";

export interface AppTourStep {
  readonly id: AppTourStepId;
  readonly anchor: string;
  readonly placeKey: string;
  readonly titleKey: string;
  readonly descriptionKey: string;
}

// A walk around the workspace, in the order the eye finds things: start a chat, watch it
// in Activity, then the rail's Tasks, Inbox and Code review. Keep it about where things
// live, not a feature inventory.
export const APP_TOUR_STEPS: readonly AppTourStep[] = [
  {
    id: "newThread",
    anchor: "newThread",
    placeKey: "chat:sections_newThread",
    titleKey: "onboarding:appTourNewChatTitle",
    descriptionKey: "onboarding:appTourNewChatDescription",
  },
  {
    id: "activity",
    anchor: "activity",
    placeKey: "workspace:profile_activity",
    titleKey: "onboarding:appTourActivityTitle",
    descriptionKey: "workspace:seeRunningTasksCompletedWorkAndAnythingThatNeeds",
  },
  {
    id: "tasks",
    anchor: "tasks",
    placeKey: "chat:tasks",
    titleKey: "onboarding:appTourTasksTitle",
    descriptionKey: "common:keepYourToDosInOnePlaceAndHand",
  },
  {
    id: "inbox",
    anchor: "inbox",
    placeKey: "workspace:inbox",
    titleKey: "onboarding:appTourInboxTitle",
    descriptionKey: "onboarding:appTourInboxDescription",
  },
  {
    id: "pullRequests",
    anchor: "pullRequests",
    placeKey: "workspace:codeReview",
    titleKey: "onboarding:appTourReviewTitle",
    descriptionKey: "onboarding:appTourReviewDescription",
  },
];
