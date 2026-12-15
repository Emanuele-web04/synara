import { type DesktopContextMenuItem, KeybindingShortcut } from "@synara/contracts";
import { Schema } from "effect";
import type { MenuItemConstructorOptions, NativeImage } from "electron";
import { keybindingShortcutToAccelerator } from "./menuShortcuts";

export const CONTEXT_MENU_MAX_DEPTH = 3;

export interface ContextMenuTemplateOptions {
  readonly platform: NodeJS.Platform;
  readonly decorateLabel: (label: string) => string;
  readonly resolveIcon: (item: DesktopContextMenuItem) => NativeImage | undefined;
  readonly onSelect: (id: string) => void;
}

const isKeybindingShortcut = Schema.is(KeybindingShortcut);

function isContextMenuItem(item: unknown): item is DesktopContextMenuItem {
  if (typeof item !== "object" || item === null) return false;
  const candidate = item as { id?: unknown; label?: unknown };
  return typeof candidate.id === "string" && typeof candidate.label === "string";
}

export function buildContextMenuTemplate(
  items: unknown,
  options: ContextMenuTemplateOptions,
  depth = 1,
): MenuItemConstructorOptions[] {
  if (!Array.isArray(items)) return [];
  const template: MenuItemConstructorOptions[] = [];
  let hasInsertedDestructiveSeparator = false;
  for (const item of items) {
    if (!isContextMenuItem(item)) continue;
    const destructive = item.destructive === true;
    const hasChildren = item.children !== undefined;
    const submenu =
      hasChildren && depth < CONTEXT_MENU_MAX_DEPTH
        ? buildContextMenuTemplate(item.children, options, depth + 1)
        : [];
    if (hasChildren && submenu.length === 0) continue;

    const shouldInsertSeparator =
      item.separatorBefore === true || (destructive && !hasInsertedDestructiveSeparator);
    if (shouldInsertSeparator && template.length > 0) {
      template.push({ type: "separator" });
    }
    if (destructive) {
      hasInsertedDestructiveSeparator = true;
    }
    const itemOption: MenuItemConstructorOptions = { label: options.decorateLabel(item.label) };
    if (hasChildren) {
      itemOption.submenu = submenu;
    } else {
      const { id } = item;
      itemOption.click = () => options.onSelect(id);
      const accelerator = isKeybindingShortcut(item.shortcut)
        ? keybindingShortcutToAccelerator(item.shortcut, options.platform, { displayOnly: true })
        : null;
      if (accelerator) {
        itemOption.accelerator = accelerator;
        itemOption.registerAccelerator = false;
      }
    }
    const icon = options.resolveIcon(item);
    if (icon) {
      itemOption.icon = icon;
    }
    template.push(itemOption);
  }
  return template;
}
