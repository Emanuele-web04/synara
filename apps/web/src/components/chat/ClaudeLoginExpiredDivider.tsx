import type { ThreadId } from "@synara/contracts";
import { memo, useState } from "react";

import { getProviderInstanceOptions, useAppSettings } from "~/appSettings";
import { useTranslation } from "~/i18n";
import { PlayIcon } from "~/lib/icons";
import { useStore } from "../../store";
import { getThreadFromState } from "../../threadDerivation";
import { ProviderIcon } from "../ProviderIcon";
import { ProviderGuidedSignIn } from "../settings/accounts/ProviderGuidedSignIn";
import type { ProviderSignInAccount } from "../settings/accounts/providerAccountShared";
import { Button } from "../ui/button";
import { TranscriptDividerRule } from "./TranscriptDividerRule";

const LOGIN_COMMAND = "claude auth login";

export const ClaudeLoginExpiredDivider = memo(function ClaudeLoginExpiredDivider({
  threadId,
  onContinue,
  continueDisabled,
}: {
  readonly threadId: ThreadId | null;
  readonly onContinue?: (() => void) | undefined;
  readonly continueDisabled?: boolean;
}) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const [signInAccount, setSignInAccount] = useState<ProviderSignInAccount | null>(null);

  const startLogin = () => {
    const thread = threadId ? getThreadFromState(useStore.getState(), threadId) : undefined;
    const claudeAccounts = getProviderInstanceOptions(settings).filter(
      (account) => account.provider === "claudeAgent",
    );
    const accountById = (instanceId: string | null | undefined) =>
      claudeAccounts.find((account) => account.instanceId === instanceId);
    setSignInAccount(
      accountById(thread?.session?.providerInstanceId) ??
        accountById(thread?.modelSelection.instanceId) ??
        accountById("claudeAgent") ??
        null,
    );
  };

  return (
    <div
      data-claude-login-expired="true"
      className="flex w-full items-center gap-4 py-3 font-system-ui"
    >
      <TranscriptDividerRule />
      <span className="inline-flex min-w-0 shrink flex-wrap items-center justify-center gap-2 text-ui-sm text-muted-foreground">
        <span className="inline-flex items-center gap-2">
          <ProviderIcon provider="claudeAgent" className="size-3.5 shrink-0" />
          {t("chat:claudeLoginExpired")}
        </span>
        {onContinue ? (
          <span className="inline-flex items-center gap-2.5 rounded-full border border-[color:var(--color-border)] bg-[var(--color-background-elevated-secondary)] py-0.5 pr-0.5 pl-3">
            <code className="font-mono text-ui-sm text-foreground">{LOGIN_COMMAND}</code>
            <Button
              size="xs"
              shape="capsule"
              className="font-medium"
              aria-label={t("chat:runClaudeLogin", { command: LOGIN_COMMAND })}
              disabled={continueDisabled === true || signInAccount !== null}
              onClick={startLogin}
            >
              <PlayIcon className="size-3" />
              {t("workspace:runDialog_run")}
            </Button>
          </span>
        ) : null}
      </span>
      <TranscriptDividerRule />
      {signInAccount ? (
        <ProviderGuidedSignIn
          key={String(signInAccount.instanceId)}
          account={signInAccount}
          savedLoginExpired
          onClosed={(signedIn) => {
            setSignInAccount(null);
            if (signedIn && continueDisabled !== true) onContinue?.();
          }}
        />
      ) : null}
    </div>
  );
});
