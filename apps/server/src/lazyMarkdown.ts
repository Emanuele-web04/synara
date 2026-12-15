import { lazyModule } from "./lazyModule.ts";

type MdastModule = typeof import("mdast-util-from-markdown");

const loadMdastModule: () => Promise<MdastModule> = lazyModule(
  () => import("mdast-util-from-markdown"),
);

export async function loadFromMarkdown(): Promise<MdastModule["fromMarkdown"]> {
  const mod = await loadMdastModule();
  return mod.fromMarkdown;
}
