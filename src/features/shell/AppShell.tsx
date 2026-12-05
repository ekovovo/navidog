import { cleanup, platform, Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import {
  Button,
  DockWorkspace,
  Icon,
  IconButton,
  MenuBar,
  Separator,
  WindowTitleBar,
  type IconName,
} from "../../components";
import {
  bindDesktopMenu,
  bindGlobalShortcuts,
  SHORTCUTS,
  shortcutLabel,
  triggerNewQuery,
} from "../../lib/shortcuts";
import { bindSettingsEffects, hydrateSettings, settings } from "../../stores/settings";
import { runUpdateCheck } from "../../stores/updater";
import {
  activeTabId,
  closeWorkspaceTab,
  commandPaletteOpen,
  dockLayout,
  INSPECTOR_PANEL_ID,
  isInspectorOpen,
  isSidebarOpen,
  NAVIGATOR_PANEL_ID,
  openNewConnectionDialog,
  openSettings,
  quickOpenOpen,
  statusInfo,
  tabsById,
  toggleInspector,
  toggleSidebar,
  type WorkspaceTab,
} from "../../stores/workspace";
import { NavidogMark } from "../../theme/Mascot";
import { CommandPalettes } from "../command-palette/CommandPalettes";
import {
  ConnectionDialog,
  MasterUnlockDialog,
  PasswordPromptDialog,
} from "../connections/ConnectionDialog";
import { InspectorPanel } from "../inspector/InspectorPanel";
import { ObjectDdlDesigner } from "../designer/ObjectDdlDesigner";
import { TableDesigner } from "../designer/TableDesigner";
import { CreateDbSchemaDialog, MaintenanceView } from "../maintenance/MaintenanceView";
import { NavigatorTree } from "../navigator/NavigatorTree";
import { ObjectListView } from "../objects/ObjectListView";
import { QueryWorkbench } from "../query/QueryWorkbench";
import { SettingsDialog } from "../settings/SettingsDialog";
import { TableViewer } from "../table-viewer/TableViewer";
import { loadConnectionStore } from "../../stores/connections";

export interface AppShellSlots {
  renderSidebar?: () => JSX.Element;
  renderInspector?: () => JSX.Element;
  renderTabContent?: (tab: WorkspaceTab) => JSX.Element;
  renderOverlays?: () => JSX.Element;
}

function tabIcon(tab: WorkspaceTab): IconName {
  switch (tab.kind) {
    case "objects":
      return "layers";
    case "table":
      return "table";
    case "query":
      return "terminal";
    case "table-designer":
      return "wrench";
    case "object-designer":
      return "file-code";
    case "maintenance":
      return "sparkles";
  }
}

function WelcomeSurface() {
  const shortcuts = [
    { label: t("command.cmd_new_connection"), key: shortcutLabel(SHORTCUTS.newConnection) },
    { label: t("command.cmd_new_query"), key: shortcutLabel(SHORTCUTS.newQuery) },
    { label: t("menu.quick_open"), key: shortcutLabel(SHORTCUTS.quickOpen) },
    { label: t("menu.command_palette"), key: shortcutLabel(SHORTCUTS.commandPalette) },
  ];

  return (
    <View class="flex-1 items-center justify-center bg-background p-8">
      <View class="w-full max-w-md items-center gap-5">
        <NavidogMark size={64} />
        <View class="items-center gap-1.5">
          <Text class="text-lg font-semibold text-foreground">{t("app.welcome_title")}</Text>
          <Text class="text-center text-xs leading-5 text-muted-foreground">
            {t("app.welcome_subtitle")}
          </Text>
        </View>

        <View class="flex-row items-center gap-2.5">
          <Button
            variant="primary"
            size="md"
            icon="plus"
            label={t("app.new_connection_cta")}
            onPress={openNewConnectionDialog}
          />
          <Button
            variant="outline"
            size="md"
            icon="terminal"
            label={t("command.cmd_new_query")}
            onPress={triggerNewQuery}
          />
        </View>

        <View class="mt-2 w-full rounded-lg border border-border bg-surface-subtle p-3">
          <Text class="mb-2 text-[11px] font-medium text-muted-foreground">
            {t("app.quick_shortcuts_title")}
          </Text>
          <View class="gap-1.5">
            <Each of={shortcuts} key={(s) => s.label}>
              {(item) => (
                <View class="flex-row items-center justify-between">
                  <Text class="text-xs text-foreground">{item().label}</Text>
                  <View class="rounded bg-muted px-1.5 py-0.5">
                    <Text class="font-mono text-[11px] text-muted-foreground">
                      {item().key}
                    </Text>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </View>
      </View>
    </View>
  );
}

/** Main unified macOS-style desktop shell with DockArea, toolbar, status bar, and overlays. */
export function AppShell(props: AppShellSlots) {
  bindSettingsEffects();
  bindDesktopMenu();
  loadConnectionStore();

  void hydrateSettings().then(() => {
    if (settings().autoCheckUpdates) {
      void runUpdateCheck(true);
    }
  });

  const unbindKeys = bindGlobalShortcuts();
  cleanup(unbindKeys);

  // Reserve exact space for macOS traffic lights (left) and Windows/Linux caption buttons (right)
  return (
    <View class="flex-1 bg-background" testID="app-shell">
      {/* Unified macOS-native title bar: nsh/base TitleBar auto-reserves traffic lights & window drag */}
      <WindowTitleBar class="h-[44px] flex-row items-center justify-between border-b border-hairline bg-sidebar pr-3">
        <View class="flex-row items-center gap-1">
          {platform.os !== "macos" && (
            <MenuBar
              titleClass="h-6 rounded px-2 text-xs text-foreground hover:bg-accent"
              popupClass="min-w-44 rounded-lg border border-border bg-popover p-1 shadow-lg"
              itemClass="h-7 flex-row items-center justify-between rounded-[6px] px-2 text-xs text-popover-foreground hover:bg-accent focus:bg-accent"
              shortcutClass="text-[11px] text-muted-foreground"
              separatorClass="my-1 h-px bg-border"
            />
          )}
          <IconButton
            icon="sidebar-left"
            size="sm"
            active={isSidebarOpen()}
            accessibilityLabel={t("menu.toggle_sidebar")}
            tooltip={`${t("menu.toggle_sidebar")} (${shortcutLabel(SHORTCUTS.toggleSidebar)})`}
            onPress={toggleSidebar}
          />
          <Separator vertical class="mx-1 h-4" />
          <Button
            variant="ghost"
            size="xs"
            icon="plus"
            label={t("app.new_connection_cta")}
            onPress={openNewConnectionDialog}
          />
          <Button
            variant="ghost"
            size="xs"
            icon="terminal"
            label={t("menu.new_query")}
            onPress={triggerNewQuery}
          />
        </View>

        {/* Center Spotlight-style quick jump bar */}
        <Button
          variant="outline"
          size="sm"
          icon="search"
          onPress={() => quickOpenOpen.set(true)}
          accessibilityLabel={t("menu.quick_open")}
          class="mx-3 h-7 max-w-80 min-w-36 flex-1 justify-between bg-card/85 px-2.5 shadow-none"
        >
          <Text class="flex-1 truncate text-xs text-muted-foreground">
            {t("command.quick_open_placeholder")}
          </Text>
          <View class="rounded bg-muted px-1.5 py-0.5">
            <Text class="font-mono text-[10px] text-muted-foreground">
              {shortcutLabel(SHORTCUTS.quickOpen)}
            </Text>
          </View>
        </Button>

        {/* Right utilities */}
        <View class="flex-row items-center gap-1">
          <IconButton
            icon="command"
            size="sm"
            accessibilityLabel={t("menu.command_palette")}
            tooltip={`${t("menu.command_palette")} (${shortcutLabel(SHORTCUTS.commandPalette)})`}
            onPress={() => commandPaletteOpen.set(true)}
          />
          <IconButton
            icon="settings"
            size="sm"
            accessibilityLabel={t("menu.settings")}
            tooltip={`${t("menu.settings")} (${shortcutLabel(SHORTCUTS.settings)})`}
            onPress={() => openSettings("general")}
          />
          <Separator vertical class="mx-1 h-4" />
          <IconButton
            icon="sidebar-right"
            size="sm"
            active={isInspectorOpen()}
            accessibilityLabel={t("menu.toggle_inspector")}
            tooltip={`${t("menu.toggle_inspector")} (${shortcutLabel(SHORTCUTS.toggleInspector)})`}
            onPress={toggleInspector}
          />
        </View>
      </WindowTitleBar>

      {/* Main dockable workspace */}
      <DockWorkspace
        layout={dockLayout()}
        onLayoutChange={({ layout }) => dockLayout.set(layout)}
        onPanelActiveChange={({ panel, active }) => {
          if (active && panel !== NAVIGATOR_PANEL_ID && panel !== INSPECTOR_PANEL_ID) {
            activeTabId.set(panel);
          }
        }}
        onPanelRemove={({ panel }) => {
          if (panel !== NAVIGATOR_PANEL_ID && panel !== INSPECTOR_PANEL_ID) {
            closeWorkspaceTab(panel);
          }
        }}
        panels={[
          { id: NAVIGATOR_PANEL_ID, closable: false, zoomable: false },
          { id: INSPECTOR_PANEL_ID, closable: false, zoomable: false },
        ]}
        renderEmpty={() => <WelcomeSurface />}
        renderTab={(dockTab) => {
          if (dockTab.panel === NAVIGATOR_PANEL_ID) {
            return (
              <View class="flex-row items-center gap-1.5">
                <Icon name="database" size={12} tone="muted-foreground" />
                <Text class="text-xs font-medium text-foreground">
                  {t("shell.sidebar_title")}
                </Text>
              </View>
            );
          }
          if (dockTab.panel === INSPECTOR_PANEL_ID) {
            return (
              <View class="flex-row items-center gap-1.5">
                <Icon name="info" size={12} tone="muted-foreground" />
                <Text class="text-xs font-medium text-foreground">
                  {t("shell.inspector_title")}
                </Text>
              </View>
            );
          }
          const tab = tabsById()[dockTab.panel];
          return (
            <View class="flex-row items-center gap-1.5">
              {tab && (
                <>
                  <Icon name={tabIcon(tab)} size={12} tone="muted-foreground" />
                  <Text class="max-w-40 truncate text-xs text-foreground">
                    {tab.title}
                  </Text>
                  {tab.dirty && <View class="size-1.5 rounded-full bg-primary" />}
                </>
              )}
              <IconButton
                icon="x"
                size="xs"
                accessibilityLabel={t("menu.close_tab")}
                onPress={() => closeWorkspaceTab(dockTab.panel)}
              />
            </View>
          );
        }}
        renderPanel={(panel) => {
          if (panel.id === NAVIGATOR_PANEL_ID) {
            return props.renderSidebar?.() ?? <NavigatorTree />;
          }
          if (panel.id === INSPECTOR_PANEL_ID) {
            return props.renderInspector?.() ?? <InspectorPanel />;
          }
          const tab = tabsById()[panel.id];
          if (!tab) return <WelcomeSurface />;
          if (props.renderTabContent) return props.renderTabContent(tab);
          if (tab.kind === "objects") return <ObjectListView tab={tab} />;
          if (tab.kind === "table") return <TableViewer tab={tab} />;
          if (tab.kind === "query") return <QueryWorkbench tab={tab} />;
          if (tab.kind === "table-designer") return <TableDesigner tab={tab} />;
          if (tab.kind === "object-designer") return <ObjectDdlDesigner tab={tab} />;
          if (tab.kind === "maintenance") return <MaintenanceView tab={tab} />;
          return (
            <View class="flex-1 items-center justify-center bg-background">
              <Text class="text-xs text-muted-foreground">{tab.title}</Text>
            </View>
          );
        }}
      />

      {/* Compact status bar */}
      <View class="h-6 flex-row items-center justify-between border-t border-border bg-surface-subtle px-3">
        <View class="flex-row items-center gap-2">
          <View
            class={`size-1.5 rounded-full ${
              statusInfo().connected ? "bg-success" : "bg-muted-foreground/50"
            }`}
          />
          <Text class="text-[11px] text-muted-foreground">
            {statusInfo().connectionLabel ?? t("app.no_connection")}
          </Text>
          {statusInfo().message && (
            <>
              <Separator vertical class="h-3" />
              <Text class="text-[11px] text-muted-foreground">{statusInfo().message}</Text>
            </>
          )}
        </View>

        <View class="flex-row items-center gap-3">
          {Boolean(statusInfo().pendingChanges && statusInfo().pendingChanges! > 0) && (
            <Text class="text-[11px] font-medium text-warning">
              {t("shell.status_changes", { count: statusInfo().pendingChanges ?? 0 })}
            </Text>
          )}
          {statusInfo().rowCount !== undefined && (
            <Text class="font-mono text-[11px] text-muted-foreground">
              {t("shell.status_rows", { count: statusInfo().rowCount ?? 0 })}
            </Text>
          )}
          {statusInfo().elapsedMs !== undefined && (
            <Text class="font-mono text-[11px] text-muted-foreground">
              {t("shell.status_elapsed", { ms: statusInfo().elapsedMs ?? 0 })}
            </Text>
          )}
        </View>
      </View>

      {/* Global overlays & native secondary windows */}
      <SettingsDialog />
      <ConnectionDialog />
      <PasswordPromptDialog />
      <MasterUnlockDialog />
      <CreateDbSchemaDialog />
      <CommandPalettes />
      {props.renderOverlays?.()}
    </View>
  );
}
