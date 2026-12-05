import { Clipboard, effect, signal, Text, View } from "nsh";
import type { TreeEntry, TreeItem } from "nsh/base";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  ConfirmDialog,
  Field,
  Icon,
  IconButton,
  LoadingIndicator,
  ModalDialog,
  NavTree,
  SearchInput,
  type IconName,
} from "../../components";
import { showContextMenu } from "../../lib/contextMenu";
import { nativeApi, type ObjectKind } from "../../lib/native";
import {
  activeConnectionId,
  activeDatabase,
  activeSchema,
  connectedStatus,
  connectingIds,
  connections,
  connectToConnection,
  databasesByConn,
  disconnectConnection,
  duplicateConnectionConfig,
  getConnectionById,
  groups,
  inspectObject,
  loadingScopes,
  objectsByScope,
  openDesignerTab,
  openEditConnectionDialog,
  openMaintenanceTab,
  openObjectListTab,
  openQueryTabForConnection,
  openTableTab,
  refreshAllObjects,
  refreshDatabases,
  removeConnectionConfig,
  removeConnectionGroup,
  saveConnectionGroup,
  schemasByConnDb,
  scopeKey,
  selectConnectionInspector,
} from "../../stores/connections";
import { openNewConnectionDialog } from "../../stores/workspace";
import {
  openCreateDatabaseDialog,
  openCreateSchemaDialog,
} from "../maintenance/MaintenanceView";

interface NodeMeta {
  type: "group" | "connection" | "database" | "schema" | "category" | "object";
  groupId?: string;
  connectionId?: string;
  database?: string;
  schema?: string;
  kind?: ObjectKind;
  name: string;
  dialect?: string;
  color?: string | null;
  connected?: boolean;
  count?: number;
}

const OBJECT_CATEGORIES: { kind: ObjectKind; label: () => string; icon: IconName }[] = [
  { kind: "table", label: () => t("navigator.cat_tables"), icon: "table" },
  { kind: "view", label: () => t("navigator.cat_views"), icon: "eye" },
  { kind: "function", label: () => t("navigator.cat_functions"), icon: "code" },
  { kind: "procedure", label: () => t("navigator.cat_procedures"), icon: "file-code" },
  { kind: "trigger", label: () => t("navigator.cat_triggers"), icon: "zap" },
  { kind: "event", label: () => t("navigator.cat_events"), icon: "clock" },
];

export function NavigatorTree() {
  const filter = signal("");
  const expanded = signal<string[]>([]);
  const selected = signal<string | null>(null);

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

  // Group create/rename dialog
  const groupModal = signal<{ open: boolean; id: string; name: string }>({
    open: false,
    id: "",
    name: "",
  });

  // Destructive confirmation state
  const pendingConfirm = signal<{
    title: string;
    body: string;
    confirmLabel: string;
    run: () => Promise<void> | void;
  } | null>(null);
  const confirmBusy = signal(false);

  const metaMap = new Map<string, NodeMeta>();

  const buildTree = (): TreeItem[] => {
    metaMap.clear();
    const q = filter().trim().toLowerCase();
    const allConns = connections();
    const allGroups = groups();
    const statusMap = connectedStatus();
    const dbsMap = databasesByConn();
    const scMap = schemasByConnDb();
    const objsMap = objectsByScope();

    const buildConnItem = (conn: (typeof allConns)[number]): TreeItem => {
      const cid = conn.id;
      const isConn = Boolean(statusMap[cid]);
      const connNodeId = `conn:${cid}`;
      metaMap.set(connNodeId, {
        type: "connection",
        connectionId: cid,
        name: conn.name,
        dialect: conn.dialect,
        color: conn.color,
        connected: isConn,
      });

      const dbs = dbsMap[cid] ?? [];
      const dbChildren: TreeItem[] = isConn
        ? dbs.map((db) => {
            const dbNodeId = `db:${cid}:${db.name}`;
            metaMap.set(dbNodeId, {
              type: "database",
              connectionId: cid,
              database: db.name,
              name: db.name,
            });

            const buildCategories = (schemaName: string | null): TreeItem[] => {
              const cats = OBJECT_CATEGORIES.filter((cat) => {
                if (conn.dialect === "sqlite") {
                  return cat.kind === "table" || cat.kind === "view" || cat.kind === "trigger";
                }
                if (conn.dialect === "postgres") {
                  return cat.kind !== "event";
                }
                return true;
              });

              return cats.map((cat) => {
                const catNodeId = `cat:${cid}:${db.name}:${schemaName ?? ""}:${cat.kind}`;
                const list =
                  objsMap[scopeKey(cid, db.name, schemaName ?? db.name, cat.kind)] ?? [];
                const filtered = q
                  ? list.filter((o) => o.name.toLowerCase().includes(q))
                  : list;
                const catLabel = cat.label();
                metaMap.set(catNodeId, {
                  type: "category",
                  connectionId: cid,
                  database: db.name,
                  schema: schemaName ?? db.name,
                  kind: cat.kind,
                  name: catLabel,
                  count: filtered.length,
                });

                const objChildren: TreeItem[] = filtered.map((obj) => {
                  const objId = `obj:${cid}:${db.name}:${schemaName ?? db.name}:${cat.kind}:${obj.name}`;
                  metaMap.set(objId, {
                    type: "object",
                    connectionId: cid,
                    database: db.name,
                    schema: schemaName ?? db.name,
                    kind: cat.kind,
                    name: obj.name,
                  });
                  return { id: objId, label: obj.name };
                });

                return { id: catNodeId, label: catLabel, children: objChildren };
              });
            };

            if (conn.dialect === "postgres") {
              const schemas = scMap[`${cid}::${db.name}`] ?? [];
              return {
                id: dbNodeId,
                label: db.name,
                children: schemas.map((sc) => {
                  const scNodeId = `sc:${cid}:${db.name}:${sc.name}`;
                  metaMap.set(scNodeId, {
                    type: "schema",
                    connectionId: cid,
                    database: db.name,
                    schema: sc.name,
                    name: sc.name,
                  });
                  return {
                    id: scNodeId,
                    label: sc.name,
                    children: buildCategories(sc.name),
                  };
                }),
              };
            }

            return {
              id: dbNodeId,
              label: db.name,
              children: buildCategories(db.name),
            };
          })
        : [];

      return {
        id: connNodeId,
        label: conn.name,
        children:
          dbChildren.length > 0
            ? dbChildren
            : [
                {
                  id: `placeholder:${cid}`,
                  label: isConn ? t("app.loading") : t("navigator.action_open_conn"),
                  disabled: true,
                },
              ],
      };
    };

    const items: TreeItem[] = [];
    for (const grp of allGroups) {
      const grpConns = allConns.filter((c) => c.groupId === grp.id);
      const grpId = `grp:${grp.id}`;
      metaMap.set(grpId, {
        type: "group",
        groupId: grp.id,
        name: grp.name,
        count: grpConns.length,
      });
      items.push({ id: grpId, label: grp.name, children: grpConns.map(buildConnItem) });
    }

    const ungrouped = allConns.filter((c) => !c.groupId);
    for (const conn of ungrouped) {
      if (q && !conn.name.toLowerCase().includes(q) && !statusMap[conn.id]) continue;
      items.push(buildConnItem(conn));
    }
    return items;
  };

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
      void refreshAllObjects(meta.connectionId, meta.database, meta.database);
    } else if (meta.type === "schema" && meta.connectionId && meta.database && meta.schema) {
      activeConnectionId.set(meta.connectionId);
      activeDatabase.set(meta.database);
      activeSchema.set(meta.schema);
      void refreshAllObjects(meta.connectionId, meta.database, meta.schema);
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
        objectsByScope()[
          scopeKey(meta.connectionId, meta.database, meta.schema, meta.kind)
        ] ?? [];
      const summary = list.find((o) => o.name === meta.name);
      void inspectObject(
        meta.connectionId,
        meta.database,
        meta.schema,
        meta.kind,
        meta.name,
        summary,
      );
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
    } else if (meta.type === "object" && meta.kind) {
      if (meta.kind === "table" || meta.kind === "view") {
        openTableTab(meta.connectionId, meta.name, meta.database, meta.schema);
      } else {
        openDesignerTab(
          meta.connectionId,
          meta.kind,
          meta.name,
          meta.database,
          meta.schema,
        );
      }
    }
  };

  const openNodeContextMenu = (meta: NodeMeta | undefined, pagePos: { x: number; y: number }) => {
    if (!meta) {
      showContextMenu(
        [
          { label: t("app.new_connection_cta"), onSelect: openNewConnectionDialog },
          {
            label: t("ctx.new_group"),
            onSelect: () => groupModal.set({ open: true, id: "", name: "" }),
          },
          { type: "separator" },
          {
            label: t("common.refresh"),
            onSelect: () => {
              const cid = activeConnectionId();
              if (cid && connectedStatus()[cid]) void refreshDatabases(cid);
            },
          },
        ],
        pagePos,
      );
      return;
    }

    if (meta.type === "group" && meta.groupId) {
      const gid = meta.groupId;
      showContextMenu(
        [
          { label: t("app.new_connection_cta"), onSelect: openNewConnectionDialog },
          { type: "separator" },
          {
            label: t("common.rename"),
            onSelect: () => groupModal.set({ open: true, id: gid, name: meta.name }),
          },
          {
            label: t("common.delete"),
            destructive: true,
            onSelect: () =>
              pendingConfirm.set({
                title: t("common.delete"),
                body: meta.name,
                confirmLabel: t("common.delete"),
                run: () => removeConnectionGroup(gid),
              }),
          },
        ],
        pagePos,
      );
      return;
    }

    if (meta.type === "connection" && meta.connectionId) {
      const cid = meta.connectionId;
      const isConn = Boolean(connectedStatus()[cid]);
      const cfg = getConnectionById(cid);
      showContextMenu(
        [
          isConn
            ? { label: t("navigator.action_close_conn"), onSelect: () => disconnectConnection(cid) }
            : {
                label: t("navigator.action_open_conn"),
                onSelect: () => void connectToConnection(cid),
              },
          { type: "separator" },
          isConn
            ? {
                label: t("menu.new_query"),
                onSelect: () => openQueryTabForConnection(cid, activeDatabase()),
              }
            : null,
          isConn && cfg?.dialect !== "sqlite"
            ? {
                label: t("navigator.action_new_database"),
                onSelect: () => openCreateDatabaseDialog(cid),
              }
            : null,
          isConn
            ? { label: t("common.refresh"), onSelect: () => void refreshDatabases(cid) }
            : null,
          isConn ? { type: "separator" } : null,
          {
            label: t("navigator.action_edit_conn"),
            onSelect: () => openEditConnectionDialog(cid),
          },
          {
            label: t("ctx.duplicate_connection"),
            onSelect: () => duplicateConnectionConfig(cid),
          },
          { type: "separator" },
          {
            label: t("navigator.action_delete_conn"),
            destructive: true,
            onSelect: () =>
              pendingConfirm.set({
                title: t("navigator.action_delete_conn"),
                body: meta.name,
                confirmLabel: t("common.delete"),
                run: () => removeConnectionConfig(cid),
              }),
          },
        ],
        pagePos,
      );
      return;
    }

    if ((meta.type === "database" || meta.type === "schema") && meta.connectionId) {
      const cid = meta.connectionId;
      const db = meta.database ?? null;
      const sc = meta.schema ?? meta.database ?? null;
      const cfg = getConnectionById(cid);
      showContextMenu(
        [
          {
            label: t("app.objects_tab"),
            onSelect: () => openObjectListTab(cid, db, sc, "table"),
          },
          {
            label: t("menu.new_query"),
            onSelect: () => openQueryTabForConnection(cid, db),
          },
          {
            label: t("navigator.action_new_table"),
            onSelect: () => openDesignerTab(cid, "table", null, db, sc),
          },
          cfg?.dialect === "postgres" && meta.type === "database"
            ? {
                label: t("navigator.action_new_schema"),
                onSelect: () => openCreateSchemaDialog(cid, db),
              }
            : null,
          { type: "separator" },
          {
            label: t("common.refresh"),
            onSelect: () => void refreshAllObjects(cid, db, sc),
          },
        ],
        pagePos,
      );
      return;
    }

    if (meta.type === "category" && meta.connectionId && meta.kind) {
      const cid = meta.connectionId;
      const db = meta.database ?? null;
      const sc = meta.schema ?? meta.database ?? null;
      const kind = meta.kind;
      showContextMenu(
        [
          {
            label: t("app.objects_tab"),
            onSelect: () => openObjectListTab(cid, db, sc, kind),
          },
          {
            label: t("common.add"),
            onSelect: () => openDesignerTab(cid, kind, null, db, sc),
          },
          { type: "separator" },
          {
            label: t("common.refresh"),
            onSelect: () => void refreshAllObjects(cid, db, sc),
          },
        ],
        pagePos,
      );
      return;
    }

    if (meta.type === "object" && meta.connectionId && meta.kind) {
      const cid = meta.connectionId;
      const db = meta.database ?? null;
      const sc = meta.schema ?? meta.database ?? null;
      const kind = meta.kind;
      const name = meta.name;
      const isTableOrView = kind === "table" || kind === "view";
      showContextMenu(
        [
          isTableOrView
            ? {
                label: t("navigator.action_open_table"),
                onSelect: () => openTableTab(cid, name, db, sc),
              }
            : null,
          {
            label: t("navigator.action_design_table"),
            onSelect: () => openDesignerTab(cid, kind, name, db, sc),
          },
          isTableOrView
            ? {
                label: t("menu.new_query"),
                onSelect: () =>
                  openQueryTabForConnection(
                    cid,
                    db,
                    `SELECT * FROM ${sc ? `"${sc}".` : ""}"${name}" LIMIT 100;`,
                  ),
              }
            : null,
          { type: "separator" },
          {
            label: t("ctx.copy_name"),
            onSelect: () => void Clipboard.writeText(name),
          },
          isTableOrView
            ? {
                label: t("ctx.copy_select"),
                onSelect: () =>
                  void Clipboard.writeText(`SELECT * FROM ${sc ? `"${sc}".` : ""}"${name}";`),
              }
            : null,
          {
            label: t("ctx.copy_ddl"),
            onSelect: () => {
              void nativeApi
                .objectDdl(cid, kind, name, db, sc)
                .then((sql) => Clipboard.writeText(sql));
            },
          },
          kind === "table" ? { type: "separator" } : null,
          kind === "table"
            ? {
                label: t("navigator.action_maintain"),
                onSelect: () => openMaintenanceTab(cid, name, db, sc),
              }
            : null,
          kind === "table"
            ? {
                label: t("navigator.action_truncate_table"),
                destructive: true,
                onSelect: () =>
                  pendingConfirm.set({
                    title: t("objects.confirm_truncate_title"),
                    body: t("objects.confirm_truncate_body", { name }),
                    confirmLabel: t("navigator.action_truncate_table"),
                    run: async () => {
                      await nativeApi.truncateTable(cid, name, db, sc);
                      await refreshAllObjects(cid, db, sc);
                    },
                  }),
              }
            : null,
          kind === "table"
            ? {
                label: t("ctx.empty_table"),
                destructive: true,
                onSelect: () =>
                  pendingConfirm.set({
                    title: t("ctx.empty_table"),
                    body: t("objects.confirm_truncate_body", { name }),
                    confirmLabel: t("ctx.empty_table"),
                    run: async () => {
                      await nativeApi.emptyTable(cid, name, db, sc);
                      await refreshAllObjects(cid, db, sc);
                    },
                  }),
              }
            : null,
          { type: "separator" },
          {
            label: t("ctx.drop_object"),
            destructive: true,
            onSelect: () =>
              pendingConfirm.set({
                title: t("objects.confirm_drop_title", { kind }),
                body: t("objects.confirm_drop_body", { kind, name }),
                confirmLabel: t("common.delete"),
                run: async () => {
                  await nativeApi.dropObject(cid, kind, name, db, sc);
                  await refreshAllObjects(cid, db, sc);
                },
              }),
          },
        ],
        pagePos,
      );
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
      return Boolean(loadingScopes()[`objs:${meta.connectionId}:${meta.database ?? ""}:${sc}`]);
    }
    return false;
  };

  const renderIcon = (meta: NodeMeta | undefined): IconName => {
    if (!meta) return "database";
    switch (meta.type) {
      case "group":
        return "folder";
      case "connection":
        return meta.dialect === "postgres"
          ? "postgres"
          : meta.dialect === "sqlite"
            ? "sqlite"
            : "mysql";
      case "database":
        return "database";
      case "schema":
        return "layers";
      case "category":
      case "object":
        return OBJECT_CATEGORIES.find((c) => c.kind === meta.kind)?.icon ?? "table";
    }
  };

  return (
    <View
      class="flex-1 bg-sidebar"
      onContextMenu={(e) => openNodeContextMenu(undefined, e.pagePosition)}
    >
      {/* Virtualized Connection & Object Tree */}
      <If when={connections().length > 0}>
        <NavTree
          items={buildTree()}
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
            return (
              <View
                class="flex-1 flex-row items-center gap-1.5"
                style={{ paddingLeft: indent }}
                onContextMenu={(e) => {
                  selected.set(entry.id);
                  openNodeContextMenu(meta, e.pagePosition);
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
                  name={renderIcon(meta)}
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

                <If when={meta?.type === "category" && (meta.count ?? 0) > 0}>
                  <Badge label={String(meta?.count ?? 0)} tone="neutral" />
                </If>
              </View>
            );
          }}
        />
      </If>

      {/* Quiet Apple-HIG Empty State (no duplicate CTA button; New Connection lives in titlebar) */}
      <If when={connections().length === 0}>
        <View class="flex-1 items-center justify-center gap-2 px-5">
          <Icon name="database" size={22} tone="muted-foreground" />
          <Text class="text-center text-xs text-muted-foreground">
            {t("navigator.empty_title")}
          </Text>
        </View>
      </If>

      {/* Navicat-style Bottom Search & Refresh Footer */}
      <View class="flex-row items-center gap-1 border-t border-hairline bg-sidebar px-2 py-1.5">
        <SearchInput
          value={filter()}
          onChange={(v) => filter.set(v)}
          placeholder={t("navigator.search_placeholder")}
          class="flex-1"
        />
        <IconButton
          icon="refresh"
          size="xs"
          accessibilityLabel={t("common.refresh")}
          tooltip={t("common.refresh")}
          onPress={() => {
            const cid = activeConnectionId();
            if (cid && connectedStatus()[cid]) {
              void refreshDatabases(cid);
            }
          }}
        />
      </View>

      {/* Create / Rename Group Modal */}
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

      {/* Destructive Confirmation Dialog */}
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
