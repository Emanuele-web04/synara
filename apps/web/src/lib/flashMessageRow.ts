export function flashMessageRow(messageId: string): void {
  const row = document.querySelector<HTMLElement>(`[data-message="${CSS.escape(messageId)}"]`);
  if (!row) return;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.classList.remove("row--flash");
  void row.offsetWidth;
  row.classList.add("row--flash");
}
