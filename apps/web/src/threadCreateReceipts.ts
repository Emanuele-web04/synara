import type { ProjectId, ThreadId } from "@synara/contracts";

// Only acknowledged local creations awaiting the matching shell update live here.
const receipts = new Map<ThreadId, { projectId: ProjectId; sequence: number }>();
let execution = new AbortController();

export function getThreadCreateLifetime(): AbortSignal {
  return execution.signal;
}

export function recordThreadCreateReceipt(
  threadId: ThreadId,
  projectId: ProjectId,
  sequence: number,
): void {
  receipts.set(threadId, { projectId, sequence });
}

export function hasThreadCreateReceiptAfter(
  threadId: ThreadId,
  projectId: ProjectId,
  shellSequence: number,
): boolean {
  const receipt = receipts.get(threadId);
  return receipt?.projectId === projectId && receipt.sequence > shellSequence;
}

export function retireThreadCreateReceipt(threadId: ThreadId, sequence: number): void {
  const accepted = receipts.get(threadId);
  if (accepted !== undefined && accepted.sequence <= sequence) receipts.delete(threadId);
}

export function retireThreadCreateReceipts(shellSequence: number): void {
  for (const [threadId, receipt] of receipts) {
    if (receipt.sequence <= shellSequence) receipts.delete(threadId);
  }
}

export function resetThreadCreateReceipts(): void {
  execution.abort();
  execution = new AbortController();
  receipts.clear();
}
