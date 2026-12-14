import type { ThreadId } from "@synara/contracts";

// Only acknowledged local creations awaiting the matching shell update live here.
const acknowledgedSequenceByThreadId = new Map<ThreadId, number>();
let receiptGeneration = 0;

export function getThreadCreateReceiptGeneration(): number {
  return receiptGeneration;
}

export function recordThreadCreateReceipt(
  threadId: ThreadId,
  sequence: number,
  generation: number,
): void {
  if (generation === receiptGeneration) acknowledgedSequenceByThreadId.set(threadId, sequence);
}

export function hasThreadCreateReceiptAfter(threadId: ThreadId, shellSequence: number): boolean {
  const acceptedSequence = acknowledgedSequenceByThreadId.get(threadId);
  return acceptedSequence !== undefined && acceptedSequence > shellSequence;
}

export function retireThreadCreateReceipt(threadId: ThreadId, sequence: number): void {
  const accepted = acknowledgedSequenceByThreadId.get(threadId);
  if (accepted !== undefined && accepted <= sequence)
    acknowledgedSequenceByThreadId.delete(threadId);
}

export function retireThreadCreateReceipts(shellSequence: number): void {
  for (const [threadId, acceptedSequence] of acknowledgedSequenceByThreadId) {
    if (acceptedSequence <= shellSequence) acknowledgedSequenceByThreadId.delete(threadId);
  }
}

export function resetThreadCreateReceipts(): void {
  receiptGeneration += 1;
  acknowledgedSequenceByThreadId.clear();
}
