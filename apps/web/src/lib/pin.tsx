import type { SVGProps } from "react";
import { PinFilledIcon, PinIcon } from "./icons";
import { t } from "~/i18n";

export function pinActionLabel(target: string, pinned: boolean): string {
  return t("chat:symbol7", {
    value0: pinned ? t("chat:pinned_unpin") : t("common:pin"),
    value1: target,
  });
}

export function PinStatusIcon({ pinned, ...props }: SVGProps<SVGSVGElement> & { pinned: boolean }) {
  const Icon = pinned ? PinFilledIcon : PinIcon;
  return <Icon {...props} />;
}
