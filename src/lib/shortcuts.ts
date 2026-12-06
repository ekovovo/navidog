import { effect, keymap } from "nsh";
import { isAvailable as desktopAvailable, Menu } from "nsh/desktop";
import { t } from "nsh/i18n";
import { runUpdateCheck } from "../stores/updater";
import {
  activeTabId,
  closeWorkspaceTab,
  commandPaletteOpen,
  cycleWorkspaceTab,
  openNewConnectionDialog,
  openSettings,
  openWorkspaceTab,
  quickOpenOpen,
  tabsById,
  toggleInspector,
  toggleSidebar,
} from "../stores/workspace";

export const SHORTCUTS = {
  commandPalette: "mod+k",
  quickOpen: "mod+p",
  newConnection: "mod+shift+n",
  newQuery: "mod+t",
  closeTab: "mod+w",
  prevTab: "mod+[",
  nextTab: "mod+]",
  toggleSidebar: "mod+1",
  toggleInspector: "mod+2",
  settings: "mod+,",
  runQuery: "mod+r",
  runQueryAlt: "mod+enter",
  runAll: "mod+shift+r",
  saveOrApply: "mod+s",
  find: "mod+f",
} as const;

export function shortcutLabel(keystroke: string): string {
  try {
    return keymap.label(keystroke);
  } catch {
    return keystroke;
  }
}

export interface GlobalActionHandlers {
  onNewQuery?: () => void;
  onRunQuery?: () => void;
  onRunAll?: () => void;
  onSaveOrApply?: () => void;
  onRefresh?: () => void;
}

let activeHandlers: GlobalActionHandlers = {};

export function registerGlobalActionHandlers(handlers: GlobalActionHandlers): void {
  activeHandlers = { ...activeHandlers, ...handlers };
}

/** Command+R: refresh the active table browser, otherwise run the active query. */
function triggerPrimaryAction(): void {
  const id = activeTabId();
  const tab = id ? tabsById()[id] : undefined;
  if (tab?.kind === "table") {
    activeHandlers.onRefresh?.();
    return;
  }
  activeHandlers.onRunQuery?.();
}

export function triggerNewQuery(): void {
  if (activeHandlers.onNewQuery) {
    activeHandlers.onNewQuery();
    return;
  }
  const id = `query-${Date.now()}`;
  openWorkspaceTab({
    id,
    kind: "query",
    title: t("query.untitled"),
    connectionId: "",
  });
}

/** Binds global window shortcuts and returns a cleanup callback. */
export function bindGlobalShortcuts(): () => void {
  return keymap.bind(
    {
      [SHORTCUTS.commandPalette]: () => commandPaletteOpen.update((v) => !v),
      [SHORTCUTS.quickOpen]: () => quickOpenOpen.update((v) => !v),
      [SHORTCUTS.newConnection]: () => openNewConnectionDialog(),
      [SHORTCUTS.newQuery]: () => triggerNewQuery(),
      [SHORTCUTS.toggleSidebar]: () => toggleSidebar(),
      [SHORTCUTS.toggleInspector]: () => toggleInspector(),
      [SHORTCUTS.settings]: () => openSettings("general"),
      [SHORTCUTS.closeTab]: () => {
        const cur = activeTabId();
        if (cur) closeWorkspaceTab(cur);
      },
      [SHORTCUTS.prevTab]: () => cycleWorkspaceTab(-1),
      [SHORTCUTS.nextTab]: () => cycleWorkspaceTab(1),
      [SHORTCUTS.runQuery]: () => triggerPrimaryAction(),
      [SHORTCUTS.runQueryAlt]: () => activeHandlers.onRunQuery?.(),
      [SHORTCUTS.runAll]: () => activeHandlers.onRunAll?.(),
      [SHORTCUTS.saveOrApply]: () => activeHandlers.onSaveOrApply?.(),
    },
    { when: "always" },
  );
}

/** Keeps the native desktop menu bar synchronized with active translations. */
export function bindDesktopMenu(): void {
  if (!desktopAvailable) return;
  effect(() => {
    const id = activeTabId();
    const onTable = id ? tabsById()[id]?.kind === "table" : false;
    Menu.setApplicationMenu([
      {
        label: t("app.name"),
        submenu: [
          {
            label: t("menu.about"),
            onSelect: () => openSettings("about"),
          },
          {
            label: t("menu.check_updates"),
            onSelect: () => {
              openSettings("updates");
              void runUpdateCheck(false);
            },
          },
          { type: "separator" },
          {
            label: t("menu.settings"),
            shortcut: SHORTCUTS.settings,
            onSelect: () => openSettings("general"),
          },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "showAll" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: t("menu.file"),
        submenu: [
          {
            label: t("menu.new_connection"),
            shortcut: SHORTCUTS.newConnection,
            onSelect: () => openNewConnectionDialog(),
          },
          {
            label: t("menu.new_query"),
            shortcut: SHORTCUTS.newQuery,
            onSelect: () => triggerNewQuery(),
          },
          { type: "separator" },
          {
            label: t("menu.close_tab"),
            shortcut: SHORTCUTS.closeTab,
            onSelect: () => {
              const cur = activeTabId();
              if (cur) closeWorkspaceTab(cur);
            },
          },
        ],
      },
      {
        label: t("menu.edit"),
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      {
        label: t("menu.view"),
        submenu: [
          {
            label: t("menu.toggle_sidebar"),
            shortcut: SHORTCUTS.toggleSidebar,
            onSelect: () => toggleSidebar(),
          },
          {
            label: t("menu.toggle_inspector"),
            shortcut: SHORTCUTS.toggleInspector,
            onSelect: () => toggleInspector(),
          },
          { type: "separator" },
          {
            label: t("menu.command_palette"),
            shortcut: SHORTCUTS.commandPalette,
            onSelect: () => commandPaletteOpen.set(true),
          },
          {
            label: t("menu.quick_open"),
            shortcut: SHORTCUTS.quickOpen,
            onSelect: () => quickOpenOpen.set(true),
          },
          { type: "separator" },
          { role: "toggleFullScreen" },
        ],
      },
      {
        label: t("menu.query"),
        submenu: [
          {
            label: onTable ? t("menu.refresh") : t("menu.run_query"),
            shortcut: SHORTCUTS.runQuery,
            onSelect: () => triggerPrimaryAction(),
          },
          {
            label: t("menu.run_all"),
            shortcut: SHORTCUTS.runAll,
            onSelect: () => activeHandlers.onRunAll?.(),
          },
        ],
      },
    ]);
  });
}
