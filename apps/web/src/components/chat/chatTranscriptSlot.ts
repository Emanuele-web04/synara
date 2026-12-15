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
  /** ChatView's send and turn state, including the gap before the provider starts. */
  readonly hasPendingTurn?: boolean;
  readonly contentInsetBottomPx: number;
  /** "ready" once the thread's history has loaded: an empty thread before that is not new. */
  readonly threadDetailHydration: ThreadDetailHydration;
  readonly onRetryThreadDetailSync: () => void;
  readonly threadError: string | null;
  readonly onDismissThreadError: () => void;
  readonly onUnblockThread: () => void;
  readonly unblockingThread: boolean;
  /** A failed turn that Continue can resume (only the latest), and when it cannot right now. */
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

/** What ChatView hands a surface that draws its pending approval itself over the composer
 * (`renderPendingApproval`: a mate's task thread): the approval waiting first, how many wait,
 * whether an answer is on its way, and ChatView's own responder. */
export interface ChatPendingApprovalSlotInput {
  readonly approval: PendingApproval;
  readonly pendingCount: number;
  readonly isResponding: boolean;
  readonly onRespond: ChatTranscriptSlotInput["onRespondToApproval"];
}
