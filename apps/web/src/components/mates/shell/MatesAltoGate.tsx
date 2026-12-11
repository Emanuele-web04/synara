// FILE: MatesAltoGate.tsx
// Purpose: What SynMate shows while the host requires Synara Alto (Pro): SynMate's face, the
//          title with its Beta badge, what it does, and the way in (Sign in while the account is
//          known to be signed out; View Alto plans). Shared by the Mates page and Settings →
//          SynMate. Sign in waits until the account's state is known, so a signed-in user never
//          sees it flash.
// Layer: SynMate UI
// Exports: MatesAltoGate

import { MATE_MASCOT_COLORS } from "@synara/contracts";

import { useAccount } from "~/hooks/useAccount";
import { useTranslation } from "~/i18n";

import { useAccountDialogStore } from "../../account/accountDialogStore";
import { useOpenSynaraPlan } from "../../settings/BillingSettingsPanel";
import { Badge } from "../../ui/badge";
import { CapsuleButton } from "../kit/controls";
import { MateMascot } from "../kit/Mascot";
import "../kit/holobot.css";
import "./shell.css";

export function MatesAltoGate() {
  const { t } = useTranslation();
  const { status: accountStatus } = useAccount();
  const openPlans = useOpenSynaraPlan();
  // Null while the account's state is still being read: neither signed in nor out yet.
  const signedOut = accountStatus?.state === "signed-out";
  const signedIn = accountStatus?.state === "signed-in";
  return (
    <div className="hb mates-shell__alto">
      <MateMascot shape="synara" color={MATE_MASCOT_COLORS[0]} size={48} mood="idle" />
      <div className="mates-shell__alto-title">
        <h2 className="text-ui-lg font-medium text-foreground">{t("mates:altoTitle")}</h2>
        <Badge variant="secondary" size="sm">
          {t("mates:betaBadge")}
        </Badge>
      </div>
      <p className="mates-shell__alto-body">{t("mates:altoDescription")}</p>
      <div className="mates-shell__alto-actions">
        {signedOut ? (
          <CapsuleButton
            kind="primary"
            onClick={() => useAccountDialogStore.getState().openSignIn()}
          >
            {t("mates:altoSignIn")}
          </CapsuleButton>
        ) : null}
        <CapsuleButton kind={signedIn ? "primary" : "normal"} onClick={openPlans}>
          {t("mates:altoViewPlans")}
        </CapsuleButton>
      </div>
    </div>
  );
}
