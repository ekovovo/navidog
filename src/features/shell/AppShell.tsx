import { cleanup, platform, Text, View, type JSX } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { t } from "nsh/i18n";
import { DockWorkspace, Icon, IconButton, LoadingIndicator, type IconName } from "../../components";
import { showContextMenu } from "../../lib/contextMenu";
import { bindDesktopMenu, bindGlobalShortcuts, registerGlobalActionHandlers } from "../../lib/shortcuts";
import {
  activeConnectionId,
  activeDatabase,
  connectedStatus,
  connectingIds,
  loadConnectionStore,
  loadingScopes,
  openQueryTabForConnection,
} from "../../stores/connections";
import { bindSettingsEffects, hydrateSettings, settings } from "../../stores/settings";
import { runUpdateCheck } from "../../stores/updater";
import {
  activeTabId,
  closeAllWorkspaceTabs,
  closeOtherWorkspaceTabs,
  closeWorkspaceTab,
  dockLayout,
  duplicateWorkspaceTab,
  hydrateWorkspace,
  inspectorSize,
  isInspectorOpen,
  isSidebarOpen,
  OBJECTS_HOME_TAB_ID,
  scheduleWorkspacePersist,
  setDockLayoutPersisted,
  setInspectorSize,
  setSidebarSize,
  sidebarSize,
  statusInfo,
  tabsById,
  type WorkspaceTab,
} from "../../stores/workspace";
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
import { TitleBar } from "./TitleBar";
import { WelcomeSurface } from "./WelcomeSurface";

export interface AppShellSlots {
  renderSidebar?: () => JSX.Element;
  renderInspector?: () => JSX.Element;
  renderTabContent?: (tab: WorkspaceTab) => JSX.Element;
  renderOverlays?: () => JSX.Element;
}

const HOME_OBJECTS_TAB: WorkspaceTab = {
  id: OBJECTS_HOME_TAB_ID,
  kind: "objects",
  title: "",
  connectionId: "",
};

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

/** Keeps tab titles crisp without leaving trailing whitespace from CSS max-width ellipsis. */
function formatTabLabel(title: string, maxChars = 24): string {
  if (title.length <= maxChars) return title;
  return `${title.slice(0, maxChars - 1)}…`;
}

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

/** Compact bottom status bar with live connection dot, global loading indicator, and row/latency metrics. */
function StatusBar() {
  const globalBusyLabel = (): string | null => {
    if (Object.keys(connectingIds()).length > 0) return t("app.connecting");
    if (Object.keys(loadingScopes()).length > 0) return t("app.loading");
    return null;
  };

  return (
    <View
      macos={{ backdrop: { material: "underWindowBackground", blending: "withinWindow", state: "followsWindowActiveState" } }}
      class={`h-6 flex-row items-center justify-between border-t border-hairline px-3 ${
        platform.os === "macos" ? "bg-surface-subtle/60" : "bg-surface-subtle"
      }`}
    >
      <View class="flex-row items-center gap-2">
        <View
          class={`size-1.5 rounded-full ${
            statusInfo().connected ? "bg-success" : "bg-muted-foreground/45"
          }`}
        />
        <Text class="text-[11px] text-muted-foreground">
          {statusInfo().connectionLabel ?? t("app.no_connection")}
        </Text>
        <If when={globalBusyLabel()}>
          {(lbl) => <LoadingIndicator label={lbl()} class="ml-1" />}
        </If>
        <If when={statusInfo().message}>
          {(msg) => <Text class="text-[11px] text-foreground">{msg()}</Text>}
        </If>
      </View>

      <View class="flex-row items-center gap-3">
        <If when={(statusInfo().pendingChanges ?? 0) > 0}>
          <Text class="text-[11px] font-medium text-warning">
            {t("shell.status_changes", { count: statusInfo().pendingChanges ?? 0 })}
          </Text>
        </If>
        <If when={statusInfo().rowCount !== undefined}>
          <Text
            class="font-mono text-[11px] text-muted-foreground"
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {t("shell.status_rows", { count: statusInfo().rowCount ?? 0 })}
          </Text>
        </If>
        <If when={statusInfo().elapsedMs !== undefined}>
          <Text
            class="font-mono text-[11px] text-muted-foreground"
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {t("shell.status_elapsed", { ms: statusInfo().elapsedMs ?? 0 })}
          </Text>
        </If>
      </View>
    </View>
  );
}

export function AppShell(props: AppShellSlots) {
  bindSettingsEffects();
  void hydrateSettings().then(() => {
    if (settings().autoCheckUpdates) {
      void runUpdateCheck(true);
    }
  });
  void hydrateWorkspace();
  loadConnectionStore();
  bindDesktopMenu();

  registerGlobalActionHandlers({
    onNewQuery: () => openQueryTabForConnection(activeConnectionId(), activeDatabase()),
  });

  const unbindShortcuts = bindGlobalShortcuts();
  cleanup(unbindShortcuts);

  const openTabContextMenu = (panelId: string, pagePos: { x: number; y: number }) => {
    const isHome = panelId === OBJECTS_HOME_TAB_ID;
    const tab = tabsById()[panelId];
    const hasOtherTabs = Object.keys(tabsById()).some((id) => id !== panelId);
    showContextMenu(
      [
        !isHome
          ? {
              label: t("menu.close_tab"),
              shortcut: "mod+w",
              onSelect: () => closeWorkspaceTab(panelId),
            }
          : null,
        {
          label: t("menu.close_other_tabs"),
          disabled: !hasOtherTabs,
          onSelect: () => closeOtherWorkspaceTabs(panelId),
        },
        {
          label: t("menu.close_all_tabs"),
          disabled: Object.keys(tabsById()).length === 0,
          onSelect: () => closeAllWorkspaceTabs(),
        },
        tab
          ? { type: "separator" as const }
          : null,
        tab
          ? {
              label: t("menu.duplicate_tab"),
              onSelect: () => duplicateWorkspaceTab(panelId),
            }
          : null,
      ],
      pagePos,
    );
  };

  const isMac = platform.os === "macos";

  return (
    <View
      testID="navidog-shell"
      class={`flex-1 ${isMac ? "bg-transparent" : "bg-background"}`}
    >
      <TitleBar />

      {/* 3-pane native macOS split view: vibrant sidebars (no redundant single-dock headers) + center DockWorkspace */}
      <ResizablePanelGroup
        axis="horizontal"
        class="flex-1"
        handleClass="w-px bg-hairline group-hover:w-[2px] group-hover:bg-primary/50 group-active:bg-primary transition-colors duration-120"
      >
        {/* Left Sidebar — native AppKit NSVisualEffectView sidebar material */}
        <ResizablePanel
          fixed
          size={sidebarSize()}
          minSize={196}
          maxSize={420}
          visible={isSidebarOpen()}
          onResize={({ size }) => setSidebarSize(size)}
          class={isMac ? "bg-transparent" : "bg-sidebar"}
        >
          <View
            macos={
              isMac
                ? { backdrop: { material: "sidebar", blending: "behindWindow", state: "followsWindowActiveState" } }
                : undefined
            }
            class={`flex-1 ${isMac ? "bg-transparent" : "bg-sidebar"}`}
          >
            {props.renderSidebar ? props.renderSidebar() : <NavigatorTree />}
          </View>
        </ResizablePanel>

        {/* Center Document Workspace — full multi-tab + drag-to-split DockArea */}
        <ResizablePanel minSize={360} class="flex-1 bg-background">
          <DockWorkspace
            layout={dockLayout()}
            onLayoutChange={({ layout }) => setDockLayoutPersisted(layout)}
            onPanelActiveChange={({ panel, active }) => {
              if (active) {
                activeTabId.set(panel);
                scheduleWorkspacePersist();
              }
            }}
            onPanelRemove={({ panel }) => {
              if (panel !== OBJECTS_HOME_TAB_ID) {
                closeWorkspaceTab(panel);
              }
            }}
            panels={[{ id: OBJECTS_HOME_TAB_ID, closable: false, zoomable: false }]}
            renderEmpty={() => <WelcomeSurface />}
            renderTab={(dockTab) => {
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
                  class="flex-row items-center gap-1"
                  onContextMenu={(e) => openTabContextMenu(dockTab.panel, e.pagePosition)}
                >
                  {tab && (
                    <>
                      <Icon name={tabIcon(tab)} size={12} tone="muted-foreground" />
                      <Text class="text-xs text-foreground">
                        {formatTabLabel(tab.title)}
                      </Text>
                      {tab.dirty && <View class="size-1.5 rounded-full bg-primary" />}
                    </>
                  )}
                  <IconButton
                    icon="x"
                    size="xs"
                    accessibilityLabel={t("menu.close_tab")}
                    onPress={() => closeWorkspaceTab(dockTab.panel)}
                    class="size-4 rounded-[4px]"
                  />
                </View>
              );
            }}
            renderPanel={(panel) => {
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
        </ResizablePanel>

        {/* Right Inspector — native AppKit NSVisualEffectView sidebar material */}
        <ResizablePanel
          fixed
          size={inspectorSize()}
          minSize={220}
          maxSize={440}
          visible={isInspectorOpen()}
          onResize={({ size }) => setInspectorSize(size)}
          class={isMac ? "bg-transparent" : "bg-sidebar"}
        >
          <View
            macos={
              isMac
                ? { backdrop: { material: "sidebar", blending: "behindWindow", state: "followsWindowActiveState" } }
                : undefined
            }
            class={`flex-1 ${isMac ? "bg-transparent" : "bg-sidebar"}`}
          >
            {props.renderInspector ? props.renderInspector() : <InspectorPanel />}
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>

      <StatusBar />

      {/* Global overlays & native secondary windows */}
      <CommandPalettes />
      <SettingsDialog />
      <ConnectionDialog />
      <PasswordPromptDialog />
      <MasterUnlockDialog />
      <CreateDbSchemaDialog />
      {props.renderOverlays?.()}
    </View>
  );
}
