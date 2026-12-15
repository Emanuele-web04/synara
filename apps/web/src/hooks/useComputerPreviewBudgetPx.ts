import { useLayoutEffect, useState } from "react";

import {
  computerPreviewBudgetPx,
  computerPreviewCardCaps,
  type ComputerPreviewCardSize,
} from "~/components/chat/ComputerPreviewPopover.logic";

const UNMEASURED_COLUMN_WIDTH_PX = 1600;

/** Keeping the column width in state re-rendered the whole chat on each frame of a sidebar slide; only the derived budget is state. */
export function useComputerPreviewBudgetPx(input: {
  column: HTMLElement | null;
  environmentInsetPx: number;
  size: ComputerPreviewCardSize;
}): number {
  const { column, environmentInsetPx, size } = input;
  const [budgetPx, setBudgetPx] = useState(() =>
    computerPreviewBudgetPx({
      mainContentWidthPx: UNMEASURED_COLUMN_WIDTH_PX,
      environmentInsetPx,
      caps: computerPreviewCardCaps(size),
    }),
  );

  useLayoutEffect(() => {
    if (!column) return;
    const caps = computerPreviewCardCaps(size);
    const update = () => {
      const next = computerPreviewBudgetPx({
        mainContentWidthPx: column.clientWidth,
        environmentInsetPx,
        caps,
      });
      setBudgetPx((previous) => (previous === next ? previous : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(column);
    return () => observer.disconnect();
  }, [column, environmentInsetPx, size]);

  return budgetPx;
}
