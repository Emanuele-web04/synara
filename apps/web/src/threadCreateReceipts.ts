import type { ThreadId } from "@synara/contracts";

// Only acknowledged local creations awaiting an authoritative shell cut live here.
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

export function retireThreadCreateReceipts(shellSequence: number): void {
  for (const [threadId, acceptedSequence] of acknowledgedSequenceByThreadId) {
    if (acceptedSequence <= shellSequence) acknowledgedSequenceByThreadId.delete(threadId);
  }
}

export function resetThreadCreateReceipts(): void {
  receiptGeneration += 1;
  acknowledgedSequenceByThreadId.clear();
}
