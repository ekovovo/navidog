import { effect, signal, Text, View } from "nsh";
import type { TreeEntry } from "nsh/base";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  ConfirmDialog,
  Field,
  Icon,
  LoadingIndicator,
  ModalDialog,
  NavTree,
  RefreshButton,
  SearchInput,
} from "../../components";
import {
  activeConnectionId,
  activeDatabase,
  activeSchema,
  connectedStatus,
  connectingIds,
  connections,
  connectToConnection,
  databasesByConn,
  ensureObjectsLoaded,
  ensureSchemasLoaded,
  getConnectionById,
  inspectObject,
  loadingScopes,
  moveConnectionToGroup,
  objectsByScope,
  openDesignerTab,
  openObjectListTab,
  openSavedQueryTab,
  openTableTab,
  refreshDatabases,
  renameSavedQueryFile,
  saveConnectionGroup,
  scopeKey,
  selectConnectionInspector,
} from "../../stores/connections";
import { showNavigatorContextMenu } from "./navigatorContextMenu";
import { buildNavigatorTree } from "./navigatorTreeBuilder";
import { iconForNode, type NodeMeta, type PendingConfirmAction } from "./navigatorTypes";

export function NavigatorTree() {
  const filter = signal("");
  const expanded = signal<string[]>([]);
  const selected = signal<string | null>(null);
  const groupModal = signal<{ open: boolean; id: string; name: string }>({
    open: false,
    id: "",
    name: "",
  });
  const renameQueryModal = signal<{
    open: boolean;
    connectionId: string;
    database: string;
    schema?: string;
    oldName: string;
    newName: string;
    error: string | null;
  }>({
    open: false,
    connectionId: "",
    database: "",
    oldName: "",
    newName: "",
    error: null,
  });
  const pendingConfirm = signal<PendingConfirmAction | null>(null);
  const confirmBusy = signal(false);

  // Drag-and-drop connection into/out of groups
  let pendingDrag: {
    connId: string;
    name: string;
    currentGroupId: string | null;
    startX: number;
    startY: number;
  } | null = null;
  const draggingConn = signal<{
    connId: string;
    name: string;
    currentGroupId: string | null;
  } | null>(null);
  const dropTarget = signal<string | "__ungroup__" | null>(null);

  const resetDrag = () => {
    pendingDrag = null;
    draggingConn.set(null);
    dropTarget.set(null);
  };

  const commitDragDrop = () => {
    const active = draggingConn();
    const target = dropTarget();
    if (active && target) {
      const nextGroupId = target === "__ungroup__" ? null : target;
      const moved = moveConnectionToGroup(active.connId, nextGroupId);
      if (moved && nextGroupId) {
        expanded.update((prev) =>
          prev.includes(`grp:${nextGroupId}`) ? prev : [...prev, `grp:${nextGroupId}`],
        );
      }
    }
    resetDrag();
  };

  // Auto-expand newly connected connections and their default database/tables category
  const autoExpandedConns = new Set<string>();
  effect(() => {
    const statusMap = connectedStatus();
    const dbsMap = databasesByConn();
    const conns = connections();
    const toAdd: string[] = [];

    for (const conn of conns) {
      if (!statusMap[conn.id]) {
        autoExpandedConns.delete(conn.id);
        continue;
      }
      const dbs = dbsMap[conn.id];
      if (!dbs || dbs.length === 0 || autoExpandedConns.has(conn.id)) continue;
      autoExpandedConns.add(conn.id);

      const defaultDb = conn.database || (conn.dialect === "sqlite" ? "main" : dbs[0]?.name);
      toAdd.push(`conn:${conn.id}`);
      if (defaultDb) {
        toAdd.push(`db:${conn.id}:${defaultDb}`);
        if (conn.dialect !== "postgres") {
          toAdd.push(`cat:${conn.id}:${defaultDb}:${defaultDb}:table`);
        }
      }
    }

    if (toAdd.length > 0) {
      expanded.update((prev) => Array.from(new Set([...prev, ...toAdd])));
    }
  });

  const metaMap = new Map<string, NodeMeta>();
  const treeItems = () => buildNavigatorTree(filter(), metaMap);

  const handleExpand = (id: string) => {
    const meta = metaMap.get(id);
    if (!meta) return;
    if (meta.type === "connection" && meta.connectionId) {
      if (!connectedStatus()[meta.connectionId]) {
        void connectToConnection(meta.connectionId);
      }
    } else if (meta.type === "database" && meta.connectionId && meta.database) {
      activeConnectionId.set(meta.connectionId);
      activeDatabase.set(meta.database);
      const cfg = getConnectionById(meta.connectionId);
      if (cfg?.dialect === "postgres") {
        void ensureSchemasLoaded(meta.connectionId, meta.database);
      } else {
        void ensureObjectsLoaded(meta.connectionId, meta.database, meta.database);
      }
    } else if (meta.type === "schema" && meta.connectionId && meta.database && meta.schema) {
      activeConnectionId.set(meta.connectionId);
      activeDatabase.set(meta.database);
      activeSchema.set(meta.schema);
      void ensureObjectsLoaded(meta.connectionId, meta.database, meta.schema);
    }
  };

  const handleSelect = (id: string) => {
    selected.set(id);
    const meta = metaMap.get(id);
    if (!meta || !meta.connectionId) return;
    activeConnectionId.set(meta.connectionId);
    if (meta.database) activeDatabase.set(meta.database);
    if (meta.schema) activeSchema.set(meta.schema);

    if (meta.type === "connection") {
      const cfg = getConnectionById(meta.connectionId);
      if (cfg) selectConnectionInspector(cfg);
    } else if (meta.type === "database" || meta.type === "schema") {
      openObjectListTab(meta.connectionId, meta.database, meta.schema ?? meta.database, "table");
    } else if (meta.type === "category" && meta.kind) {
      openObjectListTab(meta.connectionId, meta.database, meta.schema, meta.kind);
    } else if (meta.type === "object" && meta.kind) {
      const list =
        objectsByScope()[scopeKey(meta.connectionId, meta.database, meta.schema, meta.kind)] ?? [];
      const summary = list.find((o) => o.name === meta.name);
      void inspectObject(meta.connectionId, meta.database, meta.schema, meta.kind, meta.name, summary);
    }
  };

  const handleAction = (id: string) => {
    const meta = metaMap.get(id);
    if (!meta || !meta.connectionId) return;
    if (meta.type === "connection") {
      if (!connectedStatus()[meta.connectionId]) {
        void connectToConnection(meta.connectionId);
      } else {
        openObjectListTab(meta.connectionId, activeDatabase(), activeSchema(), "table");
      }
    } else if (meta.type === "saved-query") {
      openSavedQueryTab(
        meta.connectionId,
        meta.database ?? "default",
        meta.schema,
        meta.name,
      );
    } else if (meta.type === "object" && meta.kind) {
      if (meta.kind === "table" || meta.kind === "view") {
        openTableTab(meta.connectionId, meta.name, meta.database, meta.schema);
      } else {
        openDesignerTab(meta.connectionId, meta.kind, meta.name, meta.database, meta.schema);
      }
    }
  };

  const isNodeLoading = (meta: NodeMeta | undefined): boolean => {
    if (!meta?.connectionId) return false;
    if (meta.type === "connection") {
      return (
        Boolean(connectingIds()[meta.connectionId]) ||
        Boolean(loadingScopes()[`dbs:${meta.connectionId}`])
      );
    }
    if (meta.type === "database" || meta.type === "schema") {
      const sc = meta.schema ?? meta.database ?? "";
      return (
        Boolean(loadingScopes()[`objs:${meta.connectionId}:${meta.database ?? ""}:${sc}`]) ||
        Boolean(loadingScopes()[`schemas:${meta.connectionId}::${meta.database ?? ""}`])
      );
    }
    return false;
  };

  const openMenu = (meta: NodeMeta | undefined, pos: { x: number; y: number }) =>
    showNavigatorContextMenu(meta, pos, {
      onOpenGroupModal: (id, name) => groupModal.set({ open: true, id, name }),
      onOpenRenameQueryModal: (connectionId, database, schema, oldName) =>
        renameQueryModal.set({
          open: true,
          connectionId,
          database,
          schema,
          oldName,
          newName: oldName,
          error: null,
        }),
      onRequestConfirm: (action) => pendingConfirm.set(action),
    });

  return (
    <View
      class="flex-1 bg-transparent"
      onContextMenu={(e) => openMenu(undefined, e.pagePosition)}
      onMouseMove={(e) => {
        if (!pendingDrag) return;
        if (e.pressedButton !== "left") {
          resetDrag();
          return;
        }
        if (!draggingConn()) {
          const dx = e.pagePosition.x - pendingDrag.startX;
          const dy = e.pagePosition.y - pendingDrag.startY;
          if (dx * dx + dy * dy >= 36) {
            draggingConn.set({
              connId: pendingDrag.connId,
              name: pendingDrag.name,
              currentGroupId: pendingDrag.currentGroupId,
            });
          }
        }
      }}
      onMouseUp={() => commitDragDrop()}
      onMouseLeave={() => {
        if (draggingConn() || pendingDrag) resetDrag();
      }}
    >
      <If when={draggingConn()}>
        {(drag) => (
          <View class="flex-row items-center gap-1.5 border-b border-primary/30 bg-primary/12 px-2.5 py-1">
            <Icon name="folder" size={12} tone="primary" />
            <Text class="flex-1 truncate text-[11px] font-medium text-primary">
              {t("navigator.drag_to_group", { name: drag().name })}
            </Text>
          </View>
        )}
      </If>

      <If when={connections().length > 0}>
        <NavTree
          items={treeItems()}
          expanded={expanded()}
          onExpandedChange={(e) => expanded.set(e.expanded)}
          selected={selected()}
          onSelectedChange={(e) => handleSelect(e.selected)}
          onExpand={(e) => handleExpand(e.id)}
          onAction={(e) => handleAction(e.id)}
          accessibilityLabel={t("shell.sidebar_title")}
          reveal
          renderItem={(entry: TreeEntry) => {
            const meta = metaMap.get(entry.id);
            const indent = entry.depth * 14;
            const nodeBusy = () => isNodeLoading(meta);
            const isDropHighlight = () =>
              Boolean(
                draggingConn() &&
                  meta?.type === "group" &&
                  meta.groupId &&
                  dropTarget() === meta.groupId,
              );
            const isBeingDragged = () =>
              Boolean(
                meta?.type === "connection" &&
                  meta.connectionId &&
                  draggingConn()?.connId === meta.connectionId,
              );
            return (
              <View
                class={`flex-1 flex-row items-center gap-1.5 rounded-[5px] px-1 ${
                  isDropHighlight()
                    ? "bg-primary/20 ring-1 ring-primary"
                    : isBeingDragged()
                      ? "opacity-45"
                      : ""
                }`}
                style={{ paddingLeft: indent + 4 }}
                onPressDown={(e) => {
                  if (meta?.type === "connection" && meta.connectionId) {
                    const cfg = getConnectionById(meta.connectionId);
                    pendingDrag = {
                      connId: meta.connectionId,
                      name: meta.name,
                      currentGroupId: cfg?.groupId ?? null,
                      startX: e.pagePosition.x,
                      startY: e.pagePosition.y,
                    };
                  }
                }}
                onMouseEnter={() => {
                  if (draggingConn() && meta?.type === "group" && meta.groupId) {
                    dropTarget.set(meta.groupId);
                  }
                }}
                onMouseLeave={() => {
                  if (meta?.type === "group" && meta.groupId && dropTarget() === meta.groupId) {
                    dropTarget.set(null);
                  }
                }}
                onMouseUp={() => {
                  if (draggingConn() && meta?.type === "group" && meta.groupId) {
                    dropTarget.set(meta.groupId);
                    commitDragDrop();
                  }
                }}
                onContextMenu={(e) => {
                  selected.set(entry.id);
                  openMenu(meta, e.pagePosition);
                }}
              >
                <If when={entry.folder}>
                  <Icon
                    name="chevron-right"
                    size={12}
                    tone="muted-foreground"
                    class="group-aria-expanded:rotate-90"
                  />
                </If>
                <If when={!entry.folder}>
                  <View class="w-3" />
                </If>
                <If when={meta?.type === "connection" && Boolean(meta.color)}>
                  <View
                    class="size-2 rounded-full"
                    style={{ backgroundColor: meta?.color ?? undefined }}
                  />
                </If>
                <Icon
                  name={iconForNode(meta)}
                  size={13}
                  tone={meta?.connected ? "primary" : "muted-foreground"}
                />
                <Text class="flex-1 truncate text-[12.5px] text-sidebar-foreground">
                  {entry.label}
                </Text>
                <If when={nodeBusy()}>
                  <LoadingIndicator />
                </If>
                <If when={!nodeBusy() && meta?.type === "connection" && Boolean(meta.connected)}>
                  <View class="size-1.5 rounded-full bg-success" />
                </If>
                <If when={(meta?.type === "category" || meta?.type === "queries-category") && (meta.count ?? 0) > 0}>
                  <Badge label={String(meta?.count ?? 0)} tone="neutral" />
                </If>
              </View>
            );
          }}
        />
      </If>

      <If when={connections().length === 0}>
        <View class="flex-1 items-center justify-center gap-2 px-5">
          <Icon name="database" size={22} tone="muted-foreground" />
          <Text class="text-center text-xs text-muted-foreground">
            {t("navigator.empty_title")}
          </Text>
        </View>
      </If>

      <If when={Boolean(draggingConn()?.currentGroupId)}>
        <View
          class={`mx-2 mb-1.5 items-center justify-center rounded-[6px] border border-dashed px-2 py-1.5 ${
            dropTarget() === "__ungroup__"
              ? "border-primary bg-primary/15"
              : "border-border bg-surface-subtle/50"
          }`}
          onMouseEnter={() => {
            if (draggingConn()) dropTarget.set("__ungroup__");
          }}
          onMouseLeave={() => {
            if (dropTarget() === "__ungroup__") dropTarget.set(null);
          }}
          onMouseUp={() => {
            if (draggingConn()) {
              dropTarget.set("__ungroup__");
              commitDragDrop();
            }
          }}
        >
          <Text class="text-[11px] text-muted-foreground">
            {t("navigator.drop_ungroup")}
          </Text>
        </View>
      </If>

      {/* Navicat-style bottom search & refresh bar (exact h-10 alignment with TableBottomBar) */}
      <View class="h-10 flex-row items-center gap-1 border-t border-hairline bg-transparent px-2">
        <SearchInput
          value={filter()}
          onChange={(v) => filter.set(v)}
          placeholder={t("navigator.search_placeholder")}
          class="flex-1"
        />
        <RefreshButton
          loading={(() => {
            const cid = activeConnectionId();
            if (!cid) return false;
            return Boolean(connectingIds()[cid] || loadingScopes()[`dbs:${cid}`]);
          })()}
          size="xs"
          accessibilityLabel={t("common.refresh")}
          tooltip={t("common.refresh")}
          onPress={() => {
            const cid = activeConnectionId();
            if (cid && connectedStatus()[cid]) void refreshDatabases(cid);
          }}
        />
      </View>

      <ModalDialog
        open={groupModal().open}
        onClose={() => groupModal.set({ open: false, id: "", name: "" })}
        title={groupModal().id ? t("common.rename") : t("ctx.new_group")}
        size="sm"
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              label={t("common.cancel")}
              onPress={() => groupModal.set({ open: false, id: "", name: "" })}
            />
            <Button
              variant="primary"
              size="sm"
              label={t("common.save")}
              onPress={() => {
                saveConnectionGroup(groupModal().name, groupModal().id);
                groupModal.set({ open: false, id: "", name: "" });
              }}
            />
          </View>
        }
      >
        <Field
          label={t("common.name")}
          value={groupModal().name}
          onChange={(name) => groupModal.update((g) => ({ ...g, name }))}
        />
      </ModalDialog>

      <ModalDialog
        open={renameQueryModal().open}
        onClose={() => renameQueryModal.update((m) => ({ ...m, open: false, error: null }))}
        title={t("common.rename")}
        size="sm"
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              label={t("common.cancel")}
              onPress={() => renameQueryModal.update((m) => ({ ...m, open: false, error: null }))}
            />
            <Button
              variant="primary"
              size="sm"
              label={t("common.save")}
              disabled={!renameQueryModal().newName.trim()}
              onPress={() => {
                const m = renameQueryModal();
                try {
                  renameSavedQueryFile(m.connectionId, m.database, m.schema, m.oldName, m.newName.trim());
                  renameQueryModal.update((prev) => ({ ...prev, open: false, error: null }));
                } catch (err) {
                  renameQueryModal.update((prev) => ({
                    ...prev,
                    error: err instanceof Error ? err.message : String(err),
                  }));
                }
              }}
            />
          </View>
        }
      >
        <View class="gap-2">
          <Field
            label={t("query.save_name_label")}
            value={renameQueryModal().newName}
            onChange={(newName) => renameQueryModal.update((m) => ({ ...m, newName, error: null }))}
          />
          <If when={Boolean(renameQueryModal().error)}>
            <Text class="text-xs text-destructive">{renameQueryModal().error}</Text>
          </If>
        </View>
      </ModalDialog>

      <ConfirmDialog
        open={pendingConfirm() !== null}
        onClose={() => pendingConfirm.set(null)}
        onConfirm={() => {
          const act = pendingConfirm();
          if (!act) return;
          confirmBusy.set(true);
          void Promise.resolve(act.run()).finally(() => {
            confirmBusy.set(false);
            pendingConfirm.set(null);
          });
        }}
        title={pendingConfirm()?.title ?? ""}
        body={pendingConfirm()?.body ?? ""}
        confirmLabel={pendingConfirm()?.confirmLabel ?? t("common.delete")}
        cancelLabel={t("common.cancel")}
        destructive
        busy={confirmBusy()}
      />
    </View>
  );
}
