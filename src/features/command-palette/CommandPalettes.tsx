import { signal } from "nsh";
import type { CommandItem } from "nsh/base";
import { t } from "nsh/i18n";
import { CommandDialog } from "../../components";
import { SHORTCUTS, triggerNewQuery } from "../../lib/shortcuts";
import { updateSettings } from "../../stores/settings";
import { runUpdateCheck } from "../../stores/updater";
import {
  commandPaletteOpen,
  openNewConnectionDialog,
  openSettings,
  quickOpenOpen,
  toggleInspector,
  toggleSidebar,
} from "../../stores/workspace";

export interface QuickObjectEntry {
  id: string;
  label: string;
  keywords?: string[];
  group: string;
  onOpen: () => void;
}

/** Reactive registry of searchable connections, tables, views, and queries for Cmd+P. */
export const quickOpenEntries = signal<QuickObjectEntry[]>([]);

/** Global Command Palette (Cmd/Ctrl+K) and Quick Object Switcher (Cmd/Ctrl+P). */
export function CommandPalettes() {
  const paletteQuery = signal("");
  const quickQuery = signal("");

  const commandItems = (): CommandItem[] => [
    {
      id: "new-connection",
      label: t("command.cmd_new_connection"),
      group: t("command.group_actions"),
      shortcut: SHORTCUTS.newConnection,
      keywords: ["connect", "mysql", "postgres", "sqlite", "database"],
    },
    {
      id: "new-query",
      label: t("command.cmd_new_query"),
      group: t("command.group_actions"),
      shortcut: SHORTCUTS.newQuery,
      keywords: ["sql", "console", "editor"],
    },
    {
      id: "toggle-sidebar",
      label: t("command.cmd_toggle_sidebar"),
      group: t("command.group_navigation"),
      shortcut: SHORTCUTS.toggleSidebar,
      keywords: ["navigator", "connections", "panel"],
    },
    {
      id: "toggle-inspector",
      label: t("command.cmd_toggle_inspector"),
      group: t("command.group_navigation"),
      shortcut: SHORTCUTS.toggleInspector,
      keywords: ["ddl", "details", "right", "panel"],
    },
    {
      id: "open-settings",
      label: t("command.cmd_open_settings"),
      group: t("command.group_actions"),
      shortcut: SHORTCUTS.settings,
      keywords: ["preferences", "config"],
    },
    {
      id: "check-updates",
      label: t("command.cmd_check_updates"),
      group: t("command.group_actions"),
      keywords: ["upgrade", "nightly", "release"],
    },
    {
      id: "theme-light",
      label: t("command.cmd_theme_light"),
      group: t("command.group_appearance"),
      keywords: ["appearance", "bright"],
    },
    {
      id: "theme-dark",
      label: t("command.cmd_theme_dark"),
      group: t("command.group_appearance"),
      keywords: ["appearance", "night"],
    },
    {
      id: "theme-system",
      label: t("command.cmd_theme_system"),
      group: t("command.group_appearance"),
      keywords: ["appearance", "auto"],
    },
    {
      id: "lang-en",
      label: t("command.cmd_lang_en"),
      group: t("command.group_appearance"),
      keywords: ["language", "english", "locale"],
    },
    {
      id: "lang-zh",
      label: t("command.cmd_lang_zh"),
      group: t("command.group_appearance"),
      keywords: ["language", "chinese", "zhongwen", "locale"],
    },
  ];

  const handleCommand = (id: string) => {
    switch (id) {
      case "new-connection":
        openNewConnectionDialog();
        break;
      case "new-query":
        triggerNewQuery();
        break;
      case "toggle-sidebar":
        toggleSidebar();
        break;
      case "toggle-inspector":
        toggleInspector();
        break;
      case "open-settings":
        openSettings("general");
        break;
      case "check-updates":
        openSettings("updates");
        void runUpdateCheck(false);
        break;
      case "theme-light":
        updateSettings({ appearance: "light" });
        break;
      case "theme-dark":
        updateSettings({ appearance: "dark" });
        break;
      case "theme-system":
        updateSettings({ appearance: "system" });
        break;
      case "lang-en":
        updateSettings({ language: "en" });
        break;
      case "lang-zh":
        updateSettings({ language: "zh-CN" });
        break;
    }
  };

  const objectItems = (): CommandItem[] =>
    quickOpenEntries().map((e) => ({
      id: e.id,
      label: e.label,
      group: e.group,
      keywords: e.keywords,
    }));

  const handleQuickOpen = (id: string) => {
    const entry = quickOpenEntries().find((e) => e.id === id);
    entry?.onOpen();
  };

  return (
    <ViewWrapper>
      <CommandDialog
        testID="command-palette"
        open={commandPaletteOpen()}
        onClose={() => {
          commandPaletteOpen.set(false);
          paletteQuery.set("");
        }}
        query={paletteQuery()}
        onQueryChange={(q) => paletteQuery.set(q)}
        items={commandItems()}
        placeholder={t("command.palette_placeholder")}
        accessibilityLabel={t("menu.command_palette")}
        emptyText={t("common.no_results")}
        onSelect={handleCommand}
      />

      <CommandDialog
        testID="quick-open-palette"
        open={quickOpenOpen()}
        onClose={() => {
          quickOpenOpen.set(false);
          quickQuery.set("");
        }}
        query={quickQuery()}
        onQueryChange={(q) => quickQuery.set(q)}
        items={objectItems()}
        placeholder={t("command.quick_open_placeholder")}
        accessibilityLabel={t("menu.quick_open")}
        emptyText={t("common.no_results")}
        onSelect={handleQuickOpen}
      />
    </ViewWrapper>
  );
}

import { View, type JSX } from "nsh";

function ViewWrapper(props: { children?: JSX.Element }) {
  return <View>{props.children}</View>;
}
