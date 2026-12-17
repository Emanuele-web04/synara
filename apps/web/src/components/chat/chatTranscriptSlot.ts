import type {
  ApprovalRequestId,
  ProviderApprovalDecision,
  ProviderRequestKind,
  TurnId,
  UserInputQuestion,
} from "@synara/contracts";

import type { PendingUserInputDraftAnswer, PendingUserInputProgress } from "../../pendingUserInput";
import type { PendingApproval, PendingUserInput } from "../../session-logic";
import type { ThreadDetailHydration } from "../ChatView.logic";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";

export interface ChatTranscriptSlotInput {
  readonly hasPendingTurn?: boolean;
  readonly contentInsetBottomPx: number;
  readonly threadDetailHydration: ThreadDetailHydration;
  readonly onRetryThreadDetailSync: () => void;
  readonly threadError: string | null;
  readonly onDismissThreadError: () => void;
  readonly onUnblockThread: () => void;
  readonly unblockingThread: boolean;
  readonly recoverableTurnId: TurnId | null;
  readonly turnRecoveryDisabled: boolean;
  readonly onContinueFailedTurn: (turnId: TurnId) => Promise<boolean>;
  readonly onChangeRecoveryModel: () => void;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly pendingApprovals: readonly PendingApproval[];
  readonly respondingRequestKeys: readonly string[];
  readonly onRespondToApproval: (
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
    lifecycleGeneration?: string,
    requestKind?: ProviderRequestKind,
  ) => Promise<void>;
  readonly pendingUserInput: {
    readonly input: PendingUserInput | null;
    readonly progress: PendingUserInputProgress | null;
    readonly question: UserInputQuestion | null;
    readonly isResponding: boolean;
    readonly onToggleOption: (questionId: string, optionLabel: string) => unknown;
    readonly onAdvance: (overrides?: Record<string, PendingUserInputDraftAnswer>) => boolean;
    readonly onPrevious: () => void;
    readonly onCancel: () => void;
  };
}

export interface ChatPendingApprovalSlotInput {
  readonly approval: PendingApproval;
  readonly pendingCount: number;
  readonly isResponding: boolean;
  readonly onRespond: ChatTranscriptSlotInput["onRespondToApproval"];
}
