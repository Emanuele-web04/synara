import { Suspense, useState, type ReactNode } from "react";

// Do not request a lazy dialog on startup. Once opened, let it stay mounted
// for its close transition, focus restoration and subsequent opens.
export function MountOnFirstOpen({ open, children }: { open: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return open || opened ? <Suspense fallback={null}>{children}</Suspense> : null;
}
