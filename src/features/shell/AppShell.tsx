import { cleanup, platform, Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import {
  Button,
  DockWorkspace,
  Icon,
  IconButton,
  LoadingIndicator,
  MenuBar,
  Separator,
  WindowTitleBar,
  type IconName,
} from "../../components";
import { showContextMenu } from "../../lib/contextMenu";
import {
  bindDesktopMenu,
  bindGlobalShortcuts,
  SHORTCUTS,
  shortcutLabel,
  triggerNewQuery,
} from "../../lib/shortcuts";
import {
  activeConnectionId,
  activeDatabase,
  activeSchema,
  connectedStatus,
  connectingIds,
  loadingScopes,
  loadConnectionStore,
} from "../../stores/connections";
import { bindSettingsEffects, hydrateSettings, settings } from "../../stores/settings";
import { runUpdateCheck } from "../../stores/updater";
import {
  activeObjectCategory,
  activeTabId,
  closeAllWorkspaceTabs,
  closeOtherWorkspaceTabs,
  closeWorkspaceTab,
  commandPaletteOpen,
  dockLayout,
  duplicateWorkspaceTab,
  focusObjectsTab,
  hydrateWorkspace,
  INSPECTOR_PANEL_ID,
  isInspectorOpen,
  isSidebarOpen,
  NAVIGATOR_PANEL_ID,
  OBJECTS_HOME_TAB_ID,
  openNewConnectionDialog,
  openSettings,
  quickOpenOpen,
  scheduleWorkspacePersist,
  setDockLayoutPersisted,
  statusInfo,
  tabsById,
  toggleInspector,
  toggleSidebar,
  type ObjectCategoryKind,
  type WorkspaceTab,
} from "../../stores/workspace";
import { NavidogMark } from "../../theme/Mascot";
import { CommandPalettes } from "../command-palette/CommandPalettes";
import {
  ConnectionDialog,
  MasterUnlockDialog,
  PasswordPromptDialog,
} from "../connections/ConnectionDialog";
import { ObjectDdlDesigner } from "../designer/ObjectDdlDesigner";
import { TableDesigner } from "../designer/TableDesigner";
import { InspectorPanel } from "../inspector/InspectorPanel";
import { CreateDbSchemaDialog, MaintenanceView } from "../maintenance/MaintenanceView";
import { NavigatorTree } from "../navigator/NavigatorTree";
import { ObjectListView } from "../objects/ObjectListView";
import { QueryWorkbench } from "../query/QueryWorkbench";
import { SettingsDialog } from "../settings/SettingsDialog";
import { TableViewer } from "../table-viewer/TableViewer";

export interface AppShellSlots {
  renderSidebar?: () => JSX.Element;
  renderInspector?: () => JSX.Element;
  renderTabContent?: (tab: WorkspaceTab) => JSX.Element;
  renderOverlays?: () => JSX.Element;
}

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

/** Calm, focused empty canvas inside the pinned Objects tab when no connection is active. */
function WelcomeSurface() {
  const shortcuts = [
    { label: t("command.cmd_new_connection"), key: shortcutLabel(SHORTCUTS.newConnection) },
    { label: t("command.cmd_new_query"), key: shortcutLabel(SHORTCUTS.newQuery) },
    { label: t("menu.quick_open"), key: shortcutLabel(SHORTCUTS.quickOpen) },
    { label: t("menu.command_palette"), key: shortcutLabel(SHORTCUTS.commandPalette) },
  ];

  return (
    <View class="flex-1 items-center justify-center bg-background p-8">
      <View class="w-full max-w-sm items-center gap-4">
        <NavidogMark size={56} />
        <View class="items-center gap-1">
          <Text class="text-base font-semibold text-foreground">{t("app.welcome_title")}</Text>
          <Text class="text-center text-xs leading-5 text-muted-foreground">
            {t("app.welcome_subtitle")}
          </Text>
        </View>

        <View
          class="mt-1 w-full border border-border bg-card p-3"
          style={{ borderRadius: 10, borderCurve: "continuous" }}
        >
          <Text class="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {t("app.quick_shortcuts_title")}
          </Text>
          <View class="gap-1.5">
            {shortcuts.map((item) => (
              <View class="flex-row items-center justify-between">
                <Text class="text-xs text-foreground">{item.label}</Text>
                <View class="rounded bg-muted px-1.5 py-0.5">
                  <Text class="font-mono text-[11px] text-muted-foreground">{item.key}</Text>
                </View>
              </View>
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}

/** Main unified macOS-style desktop shell aligned with Navicat + Apple HIG. */
const HOME_OBJECTS_TAB: WorkspaceTab = {
  id: OBJECTS_HOME_TAB_ID,
  kind: "objects",
  title: "",
  connectionId: "",
};

/** Reactive pinned Objects tab content — swaps seamlessly between WelcomeSurface and ObjectListView. */
function ObjectsHomePanel() {
  const isConnected = () => {
    const cid = activeConnectionId();
    return Boolean(cid && connectedStatus()[cid]);
  };

  return (
    <If when={isConnected()} else={<WelcomeSurface />}>
      <ObjectListView tab={HOME_OBJECTS_TAB} syncedCategory />
    </If>
  );
}

export function AppShell(props: AppShellSlots) {
  bindSettingsEffects();
  bindDesktopMenu();
  loadConnectionStore();

  void hydrateWorkspace();
  void hydrateSettings().then(() => {
    if (settings().autoCheckUpdates) {
      void runUpdateCheck(true);
    }
  });

  const unbindKeys = bindGlobalShortcuts();
  cleanup(unbindKeys);

  const isGlobalBusy = () =>
    Object.keys(connectingIds()).length > 0 || Object.keys(loadingScopes()).length > 0;

  const globalBusyLabel = () =>
    Object.keys(connectingIds()).length > 0 ? t("app.connecting") : t("app.loading");

  const openTabContextMenu = (panelId: string, pagePosition: { x: number; y: number }) => {
    const isHome = panelId === OBJECTS_HOME_TAB_ID;
    const tab = tabsById()[panelId];
    showContextMenu(
      [
        {
          label: t("menu.close_tab"),
          shortcut: SHORTCUTS.closeTab,
          disabled: isHome,
          onSelect: () => closeWorkspaceTab(panelId),
        },
        {
          label: t("menu.close_other_tabs"),
          onSelect: () => closeOtherWorkspaceTabs(panelId),
        },
        {
          label: t("menu.close_all_tabs"),
          onSelect: () => closeAllWorkspaceTabs(),
        },
        !isHome && tab ? { type: "separator" } : null,
        !isHome && tab
          ? {
              label: t("menu.duplicate_tab"),
              onSelect: () => duplicateWorkspaceTab(panelId),
            }
          : null,
      ],
      pagePosition,
    );
  };

  return (
    <View class="flex-1 bg-background" testID="app-shell">
      {/* Unified macOS-native title bar: nsh/base TitleBar auto-reserves traffic lights & window drag */}
      <WindowTitleBar class="h-[44px] flex-row items-center justify-between border-b border-hairline bg-sidebar pr-3">
        {/* Left: Sidebar toggle | New Connection + New Query | Navicat object category switcher */}
        <View class="h-7 flex-row items-center gap-1">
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
          <Separator vertical class="mx-1" />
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
          <Separator vertical class="mx-1" />
          <View class="flex-row items-center gap-0.5">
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
                />
              );
            })}
          </View>
        </View>

        {/* Center Spotlight-style quick jump bar */}
        <Button
          variant="outline"
          size="sm"
          icon="search"
          onPress={() => quickOpenOpen.set(true)}
          accessibilityLabel={t("menu.quick_open")}
          class="mx-3 h-7 max-w-72 min-w-32 flex-1 justify-between bg-card/85 px-2.5 shadow-none"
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

        {/* Right utilities: Command Palette, Settings | Inspector toggle */}
        <View class="h-7 flex-row items-center gap-1">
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
          <Separator vertical class="mx-1" />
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
        onLayoutChange={({ layout }) => setDockLayoutPersisted(layout)}
        onPanelActiveChange={({ panel, active }) => {
          if (active && panel !== NAVIGATOR_PANEL_ID && panel !== INSPECTOR_PANEL_ID) {
            activeTabId.set(panel);
            scheduleWorkspacePersist();
          }
        }}
        onPanelRemove={({ panel }) => {
          if (
            panel !== NAVIGATOR_PANEL_ID &&
            panel !== INSPECTOR_PANEL_ID &&
            panel !== OBJECTS_HOME_TAB_ID
          ) {
            closeWorkspaceTab(panel);
          }
        }}
        panels={[
          { id: NAVIGATOR_PANEL_ID, closable: false, zoomable: false },
          { id: INSPECTOR_PANEL_ID, closable: false, zoomable: false },
          { id: OBJECTS_HOME_TAB_ID, closable: false, zoomable: false },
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
          if (dockTab.panel === OBJECTS_HOME_TAB_ID) {
            return (
              <View
                class="flex-row items-center gap-1.5"
                onContextMenu={(e) => openTabContextMenu(OBJECTS_HOME_TAB_ID, e.pagePosition)}
              >
                <Icon name="layers" size={12} tone="primary" />
                <Text class="text-xs font-medium text-foreground">
                  {t("app.objects_tab")}
                </Text>
              </View>
            );
          }
          const tab = tabsById()[dockTab.panel];
          return (
            <View
              class="flex-row items-center gap-1.5"
              onContextMenu={(e) => openTabContextMenu(dockTab.panel, e.pagePosition)}
            >
              {tab && (
                <>
                  <Icon name={tabIcon(tab)} size={12} tone="muted-foreground" />
                  <Text class="max-w-44 truncate text-xs text-foreground">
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
            return props.renderSidebar ? props.renderSidebar() : <NavigatorTree />;
          }
          if (panel.id === INSPECTOR_PANEL_ID) {
            return props.renderInspector ? props.renderInspector() : <InspectorPanel />;
          }
          if (panel.id === OBJECTS_HOME_TAB_ID) {
            return <ObjectsHomePanel />;
          }
          const tab = tabsById()[panel.id];
          if (!tab) return <WelcomeSurface />;
          if (props.renderTabContent) return props.renderTabContent(tab);
          switch (tab.kind) {
            case "objects":
              return <ObjectListView tab={tab} />;
            case "table":
              return <TableViewer tab={tab} />;
            case "query":
              return <QueryWorkbench tab={tab} />;
            case "table-designer":
              return <TableDesigner tab={tab} />;
            case "object-designer":
              return <ObjectDdlDesigner tab={tab} />;
            case "maintenance":
              return <MaintenanceView tab={tab} />;
          }
        }}
      />

      {/* Compact status bar with live global loading indicator */}
      <View class="h-6 flex-row items-center justify-between border-t border-hairline bg-surface-subtle px-3">
        <View class="flex-row items-center gap-2">
          <View
            class={`size-1.5 rounded-full ${
              statusInfo().connected ? "bg-success" : "bg-muted-foreground/50"
            }`}
          />
          <Text class="text-[11px] text-muted-foreground">
            {statusInfo().connectionLabel ?? t("app.no_connection")}
          </Text>
          {isGlobalBusy() && (
            <>
              <Separator vertical class="h-3" />
              <LoadingIndicator label={globalBusyLabel()} />
            </>
          )}
          {!isGlobalBusy() && statusInfo().message && (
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
