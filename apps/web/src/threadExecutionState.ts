import type { ProjectId, ThreadId } from "@synara/contracts";

export type PromoteThreadCreateResult = "created" | "exists" | "unavailable";

// Track removals only while a create can still reply. Shell events can overtake
// the command response without advancing the full snapshot sequence.
export const inFlightThreadCreateById = new Map<
  ThreadId,
  {
    lifetime: AbortSignal;
    projectId: ProjectId;
    promise: Promise<PromoteThreadCreateResult>;
    removedThrough?: number;
  }
>();

// Only acknowledged local creations awaiting the matching shell update live here.
const receipts = new Map<ThreadId, { projectId: ProjectId; sequence: number }>();
let execution = new AbortController();

export function getThreadExecutionLifetime(): AbortSignal {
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

export function removeThreadCreate(threadId: ThreadId, sequence: number): void {
  retireThreadCreateReceipt(threadId, sequence);
  const pending = inFlightThreadCreateById.get(threadId);
  if (pending) pending.removedThrough = Math.max(sequence, pending.removedThrough ?? 0);
}

export function removeProjectThreadCreates(projectId: ProjectId, sequence: number): void {
  for (const [threadId, receipt] of receipts) {
    if (receipt.projectId === projectId) retireThreadCreateReceipt(threadId, sequence);
  }
  for (const [threadId, pending] of inFlightThreadCreateById) {
    if (pending.projectId === projectId) removeThreadCreate(threadId, sequence);
  }
}

export function retireThreadCreateReceipts(shellSequence: number): void {
  for (const [threadId, receipt] of receipts) {
    if (receipt.sequence <= shellSequence) receipts.delete(threadId);
  }
}

export function resetThreadExecutionState(): void {
  execution.abort();
  execution = new AbortController();
  receipts.clear();
  inFlightThreadCreateById.clear();
}
