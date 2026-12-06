import { cleanup, platform, Text, View, type JSX } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { t } from "nsh/i18n";
import {
  AppTooltip,
  Button,
  CopyErrorButton,
  DockWorkspace,
  EmptyState,
  Icon,
  IconButton,
  LoadingIndicator,
  type IconName,
} from "../../components";
import { showContextMenu } from "../../lib/contextMenu";
import { bindDesktopMenu, bindGlobalShortcuts, registerGlobalActionHandlers } from "../../lib/shortcuts";
import {
  activeConnectionId,
  activeDatabase,
  connectedStatus,
  connectingIds,
  connectionErrorById,
  connections,
  connectToConnection,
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
function formatTabLabel(title: string, maxChars = 20): string {
  if (title.length <= maxChars) return title;
  return `${title.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Guards restored connection-dependent tabs while their connection is offline:
 * avoids firing disconnected RPC errors on startup and auto-mounts the tab as
 * soon as the connection opens (from this CTA or from the sidebar).
 */
function ConnectedTabGate(props: { tab: WorkspaceTab; children: JSX.Element }) {
  const conn = () => connections().find((c) => c.id === props.tab.connectionId);
  const isConnected = () => Boolean(conn() && connectedStatus()[conn()!.id]);
  const isConnecting = () => Boolean(conn() && connectingIds()[conn()!.id]);
  const connError = () => connectionErrorById()[props.tab.connectionId];
  const targetLabel = () => props.tab.objectName ?? props.tab.title;

  return (
    <View class="flex-1 bg-background">
      <If
        when={isConnected()}
        else={
          <If
            when={conn()}
            else={
              <EmptyState
                showMark
                title={t("shell.tab_connection_missing_title")}
                description={t("shell.tab_connection_missing_desc", { target: targetLabel() })}
                action={
                  <Button
                    testID="disconnected-tab-close"
                    size="sm"
                    variant="outline"
                    label={t("menu.close_tab")}
                    onPress={() => closeWorkspaceTab(props.tab.id)}
                  />
                }
              />
            }
          >
            {(c) => (
              <EmptyState
                showMark
                title={t("shell.tab_disconnected_title")}
                description={t("shell.tab_disconnected_desc", {
                  connection: c().name,
                  target: targetLabel(),
                })}
                action={
                  <View class="items-center gap-2">
                    <View class="flex-row items-center gap-2">
                      <Button
                        testID="disconnected-tab-connect"
                        size="sm"
                        variant="primary"
                        icon="link"
                        busy={isConnecting()}
                        disabled={isConnecting()}
                        label={isConnecting() ? t("app.connecting") : t("shell.tab_connect_cta")}
                        onPress={() => void connectToConnection(props.tab.connectionId)}
                      />
                      <Button
                        testID="disconnected-tab-close"
                        size="sm"
                        variant="outline"
                        label={t("menu.close_tab")}
                        onPress={() => closeWorkspaceTab(props.tab.id)}
                      />
                    </View>
                    <If when={connError()}>
                      {(err) => (
                        <View class="max-w-sm flex-row items-start justify-center gap-1.5">
                          <Text
                            testID="disconnected-tab-error"
                            class="flex-1 text-center text-xs text-destructive"
                          >
                            {err()}
                          </Text>
                          <CopyErrorButton text={err()} />
                        </View>
                      )}
                    </If>
                  </View>
                }
              />
            )}
          </If>
        }
      >
        {props.children}
      </If>
    </View>
  );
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
      <View class="min-w-0 flex-1 flex-row items-center gap-2 overflow-hidden pr-2">
        <View
          class={`size-1.5 shrink-0 rounded-full ${
            statusInfo().connected ? "bg-success" : "bg-muted-foreground/45"
          }`}
        />
        <Text
          class="max-w-52 shrink-0 truncate text-[11px] text-muted-foreground"
          tooltip={
            <AppTooltip text={statusInfo().connectionLabel ?? t("app.no_connection")} />
          }
        >
          {statusInfo().connectionLabel ?? t("app.no_connection")}
        </Text>
        <If when={globalBusyLabel()}>
          {(lbl) => <LoadingIndicator label={lbl()} class="ml-1 shrink-0" />}
        </If>
        <If when={statusInfo().message}>
          {(msg) => (
            <Text
              class="min-w-0 flex-1 truncate text-[11px] text-foreground"
              tooltip={<AppTooltip text={msg()} />}
            >
              {msg()}
            </Text>
          )}
        </If>
      </View>

      <View class="shrink-0 flex-row items-center gap-3">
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
                  tooltip={tab ? <AppTooltip text={tab.title} /> : undefined}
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
                  <View
                    class="shrink-0"
                    onTouchStart={(e) => e.stopPropagation()}
                    onTouchMove={(e) => e.stopPropagation()}
                    onStartShouldSetResponder={() => true}
                    onResponderTerminationRequest={() => false}
                  >
                    <IconButton
                      icon="x"
                      iconSize={11}
                      size="xs"
                      hitSlop={4}
                      accessibilityLabel={t("menu.close_tab")}
                      onPress={() => closeWorkspaceTab(dockTab.panel)}
                      class="size-5 shrink-0 rounded-[4px]"
                    />
                  </View>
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
                  return (
                    <ConnectedTabGate tab={tab}>
                      <ObjectListView tab={tab} />
                    </ConnectedTabGate>
                  );
                case "table":
                  return (
                    <ConnectedTabGate tab={tab}>
                      <TableViewer tab={tab} />
                    </ConnectedTabGate>
                  );
                case "query":
                  return <QueryWorkbench tab={tab} />;
                case "table-designer":
                  return (
                    <ConnectedTabGate tab={tab}>
                      <TableDesigner tab={tab} />
                    </ConnectedTabGate>
                  );
                case "object-designer":
                  return (
                    <ConnectedTabGate tab={tab}>
                      <ObjectDdlDesigner tab={tab} />
                    </ConnectedTabGate>
                  );
                case "maintenance":
                  return (
                    <ConnectedTabGate tab={tab}>
                      <MaintenanceView tab={tab} />
                    </ConnectedTabGate>
                  );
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
