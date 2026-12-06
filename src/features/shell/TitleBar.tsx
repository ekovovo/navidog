import { platform, Text, View } from "nsh";
import { TitleBar as WindowTitleBar } from "nsh/base";
import { t } from "nsh/i18n";
import { AppTooltip, Button, IconButton, Separator, type IconName } from "../../components";
import { SHORTCUTS, shortcutLabel, triggerNewQuery } from "../../lib/shortcuts";
import {
  activeObjectCategory,
  activeTabId,
  commandPaletteOpen,
  focusObjectsTab,
  isInspectorOpen,
  isSidebarOpen,
  OBJECTS_HOME_TAB_ID,
  openNewConnectionDialog,
  openSettings,
  quickOpenOpen,
  toggleInspector,
  toggleSidebar,
  type ObjectCategoryKind,
} from "../../stores/workspace";

const TOOLBAR_CATEGORIES: Array<{
  kind: ObjectCategoryKind;
  icon: IconName;
  label: () => string;
}> = [
  { kind: "table", icon: "table", label: () => t("navigator.cat_tables") },
  { kind: "view", icon: "eye", label: () => t("navigator.cat_views") },
  { kind: "function", icon: "code", label: () => t("navigator.cat_functions") },
  { kind: "trigger", icon: "zap", label: () => t("navigator.cat_triggers") },
];

/**
 * Unified macOS 48px toolbar with native titlebar vibrancy and Liquid Glass pill clusters
 * (falls back cleanly to translucent subtle surfaces on earlier OS versions).
 */
export function TitleBar() {
  const isMac = platform.os === "macos";

  return (
    <View
      macos={
        isMac
          ? { backdrop: { material: "titlebar", blending: "withinWindow", state: "followsWindowActiveState" } }
          : undefined
      }
      class={`shrink-0 border-b border-hairline ${isMac ? "bg-transparent" : "bg-surface-subtle"}`}
    >
      <WindowTitleBar class="min-h-12 flex-row items-center justify-between">
        {/* Leading toolbar cluster: never put pl-/pr-/px-/p- on WindowTitleBar itself or it overwrites OS window-control insets */}
        <View class={`h-8 shrink-0 flex-row items-center gap-2 ${isMac ? "pl-1" : "pl-3"}`}>

        {/* Primary actions pill */}
        <View
          class="h-8 flex-row items-center gap-0.5 border border-border/60 bg-secondary/70 px-1"
          style={{
            borderRadius: 16,
            borderCurve: "continuous",
            ...(isMac ? { glassEffect: "regular" as const } : {}),
          }}
        >
          <IconButton
            icon="sidebar-left"
            size="sm"
            active={isSidebarOpen()}
            accessibilityLabel={t("menu.toggle_sidebar")}
            tooltip={`${t("menu.toggle_sidebar")} (${shortcutLabel(SHORTCUTS.toggleSidebar)})`}
            onPress={toggleSidebar}
            class="rounded-full"
          />
          <Separator vertical class="mx-0.5" />
          <Button
            variant="ghost"
            size="xs"
            icon="plus"
            label={t("app.new_connection_cta")}
            onPress={openNewConnectionDialog}
            class="h-7 rounded-full px-2.5"
          />
          <Button
            variant="ghost"
            size="xs"
            icon="terminal"
            label={t("menu.new_query")}
            onPress={triggerNewQuery}
            class="h-7 rounded-full px-2.5"
          />
        </View>

        {/* Navicat-aligned object category segmented pill */}
        <View
          class="h-8 flex-row items-center gap-0.5 border border-border/60 bg-secondary/70 p-0.5"
          style={{
            borderRadius: 16,
            borderCurve: "continuous",
            ...(isMac ? { glassEffect: "regular" as const } : {}),
          }}
        >
          {TOOLBAR_CATEGORIES.map((cat) => {
            const isSelected = () =>
              activeTabId() === OBJECTS_HOME_TAB_ID && activeObjectCategory() === cat.kind;
            return (
              <Button
                variant={isSelected() ? "secondary" : "ghost"}
                size="xs"
                icon={cat.icon}
                label={cat.label()}
                onPress={() => focusObjectsTab(cat.kind)}
                class={`h-7 rounded-full px-2.5 ${isSelected() ? "border-border/70 bg-card/90 shadow-xs" : ""}`}
              />
            );
          })}
        </View>
      </View>

      {/* Center Spotlight-style quick jump capsule */}
      <Button
        variant="ghost"
        size="sm"
        icon="search"
        onPress={() => quickOpenOpen.set(true)}
        accessibilityLabel={t("menu.quick_open")}
        tooltip={
          <AppTooltip
            text={`${t("command.quick_open_placeholder")} (${shortcutLabel(SHORTCUTS.quickOpen)})`}
          />
        }
        class="mx-3 h-8 max-w-72 min-w-24 flex-1 justify-between border border-border/60 bg-secondary/70 px-3 hover:bg-accent/70"
        style={{
          borderRadius: 16,
          borderCurve: "continuous",
          ...(isMac ? { glassEffect: "regular" as const } : {}),
        }}
      >
        <Text class="flex-1 truncate text-xs text-muted-foreground">
          {t("command.quick_open_placeholder")}
        </Text>
        <View class="rounded-full bg-muted px-1.5 py-0.5">
          <Text class="font-mono text-[10px] text-muted-foreground">
            {shortcutLabel(SHORTCUTS.quickOpen)}
          </Text>
        </View>
      </Button>

      {/* Trailing utility capsule: Command Palette, Settings | Inspector toggle */}
      <View
        testID="titlebar-trailing"
        class="mr-3 h-8 shrink-0 flex-row items-center gap-0.5 border border-border/60 bg-secondary/70 px-1"
        style={{
          borderRadius: 16,
          borderCurve: "continuous",
          ...(isMac ? { glassEffect: "regular" as const } : {}),
        }}
      >
        <IconButton
          icon="command"
          size="sm"
          accessibilityLabel={t("menu.command_palette")}
          tooltip={`${t("menu.command_palette")} (${shortcutLabel(SHORTCUTS.commandPalette)})`}
          onPress={() => commandPaletteOpen.set(true)}
          class="rounded-full"
        />
        <IconButton
          icon="settings"
          size="sm"
          accessibilityLabel={t("menu.settings")}
          tooltip={`${t("menu.settings")} (${shortcutLabel(SHORTCUTS.settings)})`}
          onPress={() => openSettings("general")}
          class="rounded-full"
        />
        <Separator vertical class="mx-0.5" />
        <IconButton
          icon="sidebar-right"
          size="sm"
          active={isInspectorOpen()}
          accessibilityLabel={t("menu.toggle_inspector")}
          tooltip={`${t("menu.toggle_inspector")} (${shortcutLabel(SHORTCUTS.toggleInspector)})`}
          onPress={toggleInspector}
          class="rounded-full"
        />
      </View>
    </WindowTitleBar>
    </View>
  );
}
