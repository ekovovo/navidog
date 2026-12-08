import { effect, signal, Text, View } from "nsh";
import type { TreeEntry } from "nsh/base";
import { t } from "nsh/i18n";
import {
  AppTooltip,
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  Field,
  Icon,
  LoadingIndicator,
  ModalDialog,
  NavTree,
  RefreshButton,
  SearchInput,
} from "../../components";
import { createDebouncedSearch } from "../../lib/debounce";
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
  groups,
  inspectObject,
  loadingScopes,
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
  const { value: filter, debounced: debouncedFilter, set: setFilterDebounced } =
    createDebouncedSearch(100);
  const expanded = signal<string[]>([]);
  const selected = signal<string | null>(null);
  const groupModal = signal<{
    open: boolean;
    id: string;
    name: string;
    parentId?: string | null;
  }>({
    open: false,
    id: "",
    name: "",
    parentId: null,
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

  // Auto-expand newly connected connections and prune expanded nodes when disconnected
  const autoExpandedConns = new Set<string>();
  effect(() => {
    const statusMap = connectedStatus();
    const dbsMap = databasesByConn();
    const conns = connections();
    const toAdd: string[] = [];
    const disconnectedIds: string[] = [];

    for (const conn of conns) {
      if (!statusMap[conn.id]) {
        if (autoExpandedConns.delete(conn.id)) {
          disconnectedIds.push(conn.id);
        }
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

    if (disconnectedIds.length > 0 || toAdd.length > 0) {
      expanded.update((prev) => {
        let next = prev;
        if (disconnectedIds.length > 0) {
          next = prev.filter((id) => !disconnectedIds.some((cid) => id === `conn:${cid}` || id.includes(`:${cid}:`)));
        }
        if (toAdd.length > 0) {
          next = Array.from(new Set([...next, ...toAdd]));
        }
        return next;
      });
    }
  });

  const metaMap = new Map<string, NodeMeta>();
  const treeItems = () => buildNavigatorTree(debouncedFilter(), metaMap, new Set(expanded()));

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
      onOpenGroupModal: (id, name, parentId) =>
        groupModal.set({ open: true, id, name, parentId }),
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
    >
      <If when={connections().length > 0 || groups().length > 0}>
        <NavTree
          items={treeItems()}
          expanded={expanded()}
          onExpandedChange={(e) => expanded.set(e.expanded)}
          selected={selected()}
          onSelectedChange={(e) => handleSelect(e.selected)}
          onExpand={(e) => handleExpand(e.id)}
          onAction={(e) => handleAction(e.id)}
          accessibilityLabel={t("shell.sidebar_title")}
          renderItem={(entry: TreeEntry) => {
            const meta = metaMap.get(entry.id);
            const indent = entry.depth * 14;
            const nodeBusy = () => isNodeLoading(meta);
            return (
              <View
                testID={entry.id}
                class="h-[27px] w-full flex-row items-center gap-1.5 px-1.5"
                style={{ paddingLeft: indent + 6 }}
                tooltip={entry.label ? <AppTooltip text={entry.label} /> : undefined}
                onContextMenu={(e) => {
                  selected.set(entry.id);
                  openMenu(metaMap.get(entry.id) ?? meta, e.pagePosition);
                }}
              >
                <If when={entry.folder}>
                  <Icon
                    name="chevron-right"
                    size={12}
                    tone="muted-foreground"
                    class="transition-transform duration-120 group-aria-expanded:rotate-90"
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

      <If when={connections().length === 0 && groups().length === 0}>
        <View class="flex-1 items-center justify-center gap-2 px-5">
          <Icon name="database" size={22} tone="muted-foreground" />
          <Text class="text-center text-xs text-muted-foreground">
            {t("navigator.empty_title")}
          </Text>
        </View>
      </If>

      {/* Navicat-style bottom search & refresh bar (exact h-10 alignment with TableBottomBar) */}
      <View class="h-10 flex-row items-center gap-1 border-t border-hairline bg-transparent px-2">
        <SearchInput
          value={filter()}
          onChange={setFilterDebounced}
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
                const gm = groupModal();
                saveConnectionGroup(gm.name, gm.id, gm.id ? undefined : (gm.parentId ?? null));
                groupModal.set({ open: false, id: "", name: "", parentId: null });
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
          <If when={renameQueryModal().error}>
            {(err) => <ErrorBanner message={err()} variant="inline" />}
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
          void Promise.resolve()
            .then(() => act.run())
            .finally(() => {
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
