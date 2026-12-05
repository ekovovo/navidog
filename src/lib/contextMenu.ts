import { isAvailable as desktopAvailable, Menu, type MenuItem } from "nsh/desktop";
import type { Point } from "nsh";

/** Opens a native desktop context menu at the given window coordinates (no-op off desktop). */
export function showContextMenu(
  items: readonly (MenuItem | null | undefined | false)[],
  at?: Point,
): void {
  if (!desktopAvailable) return;
  const filtered = items.filter(Boolean);
  if (filtered.length === 0) return;
  void Menu.popup(filtered, at);
}
