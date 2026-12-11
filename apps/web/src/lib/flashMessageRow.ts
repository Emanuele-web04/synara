// FILE: flashMessageRow.ts
// Purpose: Brings a message into view and flashes it on a surface that draws its own rows and
//          marks each with `data-message` (SynMate's mate chats): a find match, a reply's quote, a
//          pinned or starred message.
// Layer: Web DOM helper
// Exports: flashMessageRow

/** Scrolls the row of `messageId` to the middle of its view and restarts its `row--flash`
 * animation. Does nothing when no such row is drawn. */
export function flashMessageRow(messageId: string): void {
  const row = document.querySelector<HTMLElement>(`[data-message="${CSS.escape(messageId)}"]`);
  if (!row) return;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.classList.remove("row--flash");
  // Reading the layout between the two lets the animation start again.
  void row.offsetWidth;
  row.classList.add("row--flash");
}
