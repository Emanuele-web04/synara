import type { ThreadId } from "@synara/contracts";

import type { RightDockPane } from "~/rightDockStore.logic";

import { PanelStateMessage } from "~/components/chat/PanelStateMessage";
import {
  pullRequestDetailInputFromPane,
  pullRequestDetailInputKey,
} from "./pullRequestDetail.logic";
import { PullRequestDetailPanel } from "./PullRequestDetailPanel";
import { useHostThreadSidechatAsk } from "./useHostThreadSidechatAsk";
import { useTranslation } from "~/i18n";

export function PullRequestDockPane({
  pane,
  hostThreadId,
  onClose,
  onSelectPullRequest,
  pollingEnabled: pollingEnabledProp,
}: {
  pane: RightDockPane;
  hostThreadId?: ThreadId | undefined;
  onClose?: (() => void) | undefined;
  onSelectPullRequest?: ((number: number) => void) | undefined;
  pollingEnabled?: boolean;
}) {
  const { t } = useTranslation();

  const pollingEnabled = pollingEnabledProp ?? true;
  const hostSidechat = useHostThreadSidechatAsk(hostThreadId ?? null);
  const input = pullRequestDetailInputFromPane(pane);
  if (!input) {
    return <PanelStateMessage>{t("git:selectAPullRequestToOpenItHere")}</PanelStateMessage>;
  }
  return (
    <PullRequestDetailPanel
      key={pullRequestDetailInputKey(input)}
      input={input}
      initialTab={pane.pullRequestInitialTab ?? "summary"}
      pollingEnabled={pollingEnabled}
      onAsk={hostSidechat.ask}
      askPending={hostSidechat.pending}
      {...(onClose ? { onClose } : {})}
      {...(onSelectPullRequest ? { onSelectPullRequest } : {})}
    />
  );
}

export default PullRequestDockPane;
