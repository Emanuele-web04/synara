// Only clicks on ordinary controls. Record a structural path, never keystrokes,
// form values, element text, attributes, coordinates or URLs.
export function observeClicks(
  operation: "start" | "read" | "stop",
  id: string,
  origin: string,
  ms: number,
) {
  const state = globalThis as typeof globalThis & {
    synaraDemo?: { id: string; steps: string[]; stop: () => void };
  };
  if (operation === "stop") {
    if (state.synaraDemo?.id === id) {
      state.synaraDemo.stop();
      delete state.synaraDemo;
    }
    return;
  }
  if (location.origin !== origin) throw new Error("Document changed");
  if (operation === "read") return state.synaraDemo?.id === id ? state.synaraDemo.steps : undefined;
  const steps: string[] = [];
  const controller = new AbortController();
  const stop = () => controller.abort();
  state.synaraDemo?.stop();
  state.synaraDemo = { steps, id, stop };
  setTimeout(stop, ms);
  document.addEventListener(
    "click",
    (event) => {
      if (!event.isTrusted || steps.length >= 100 || !(event.target instanceof Element)) return;
      const control = event.target.closest("a,button,summary,[role=button],[role=link]");
      if (!control || control.closest("form,input,textarea,select,[contenteditable]")) return;
      const path: string[] = [];
      for (
        let node: Element | null = control;
        node?.parentElement && path.length < 20;
        node = node.parentElement
      ) {
        const index = Array.from(node.parentElement.children).indexOf(node) + 1;
        path.unshift(node.localName + ":nth-child(" + index + ")");
      }
      steps.push(path.join(" > "));
    },
    { signal: controller.signal, capture: true },
  );
  return true;
}

export function consoleText(args: unknown): string {
  if (!Array.isArray(args)) return "";
  const line = args
    .slice(0, 8)
    .map((arg) => {
      const value = arg?.value;
      return ["string", "boolean", "number"].includes(typeof value)
        ? String(value).slice(0, 500)
        : "[omitted]";
    })
    .join(" ")
    .slice(0, 500);
  return /token|password|bearer|session|secret|authorization|cookie|api[-_ ]?key|https?:|[a-z0-9_+-]{24}/i.test(
    line,
  )
    ? "[redacted]"
    : line;
}
