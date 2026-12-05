import { signal, Text, View } from "nsh";
import type { TreeEntry, TreeItem } from "nsh/base";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  Icon,
  IconButton,
  NavTree,
  SearchInput,
  type IconName,
} from "../../components";
import type { ObjectKind } from "../../lib/native";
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
  getConnectionById,
  groups,
  inspectObject,
  objectsByScope,
  openDesignerTab,
  openEditConnectionDialog,
  openObjectListTab,
  openQueryTabForConnection,
  openTableTab,
  refreshAllObjects,
  refreshDatabases,
  removeConnectionConfig,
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
      metaMap.set(grpId, { type: "group", name: grp.name, count: grpConns.length });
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

  const selectedConnId = () => {
    const sel = selected();
    const meta = sel ? metaMap.get(sel) : undefined;
    return meta?.connectionId ?? activeConnectionId();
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
    <View class="flex-1 bg-sidebar">
      {/* Header */}
      <View class="h-9 flex-row items-center justify-between border-b border-sidebar-border px-2.5">
        <Text class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("shell.sidebar_title")}
        </Text>
        <View class="flex-row items-center gap-0.5">
          <IconButton
            icon="plus"
            size="xs"
            accessibilityLabel={t("app.new_connection_cta")}
            tooltip={t("app.new_connection_cta")}
            onPress={openNewConnectionDialog}
          />
          <IconButton
            icon="refresh"
            size="xs"
            accessibilityLabel={t("common.refresh")}
            tooltip={t("common.refresh")}
            onPress={() => {
              const cid = selectedConnId();
              if (cid && connectedStatus()[cid]) {
                void refreshDatabases(cid);
              }
            }}
          />
        </View>
      </View>

      {/* Search filter */}
      <View class="border-b border-sidebar-border px-2 py-1.5">
        <SearchInput
          value={filter()}
          onChange={(v) => filter.set(v)}
          placeholder={t("navigator.search_placeholder")}
        />
      </View>

      {/* Active connection quick action strip */}
      <If when={selectedConnId()}>
        {(cid) => (
          <View class="flex-row items-center justify-between border-b border-sidebar-border bg-surface-subtle/60 px-2 py-1">
            <View class="flex-row items-center gap-1">
              <If when={Boolean(connectedStatus()[cid()])}>
                <>
                  <IconButton
                    icon="terminal"
                    size="xs"
                    accessibilityLabel={t("menu.new_query")}
                    tooltip={t("menu.new_query")}
                    onPress={() => openQueryTabForConnection(cid(), activeDatabase())}
                  />
                  <IconButton
                    icon="table"
                    size="xs"
                    accessibilityLabel={t("navigator.action_new_table")}
                    tooltip={t("navigator.action_new_table")}
                    onPress={() =>
                      openDesignerTab(cid(), "table", null, activeDatabase(), activeSchema())
                    }
                  />
                  <If when={getConnectionById(cid())?.dialect !== "sqlite"}>
                    <IconButton
                      icon="database"
                      size="xs"
                      accessibilityLabel={t("navigator.action_new_database")}
                      tooltip={t("navigator.action_new_database")}
                      onPress={() => openCreateDatabaseDialog(cid())}
                    />
                  </If>
                  <If when={getConnectionById(cid())?.dialect === "postgres"}>
                    <IconButton
                      icon="layers"
                      size="xs"
                      accessibilityLabel={t("navigator.action_new_schema")}
                      tooltip={t("navigator.action_new_schema")}
                      onPress={() => openCreateSchemaDialog(cid(), activeDatabase())}
                    />
                  </If>
                  <IconButton
                    icon="lock"
                    size="xs"
                    accessibilityLabel={t("navigator.action_close_conn")}
                    tooltip={t("navigator.action_close_conn")}
                    onPress={() => disconnectConnection(cid())}
                  />
                </>
              </If>
              <If when={!connectedStatus()[cid()]}>
                <Button
                  variant="ghost"
                  size="xs"
                  icon="unlock"
                  busy={Boolean(connectingIds()[cid()])}
                  label={t("navigator.action_open_conn")}
                  onPress={() => void connectToConnection(cid())}
                />
              </If>
            </View>
            <View class="flex-row items-center gap-0.5">
              <IconButton
                icon="edit"
                size="xs"
                accessibilityLabel={t("navigator.action_edit_conn")}
                tooltip={t("navigator.action_edit_conn")}
                onPress={() => openEditConnectionDialog(cid())}
              />
              <IconButton
                icon="trash"
                size="xs"
                accessibilityLabel={t("navigator.action_delete_conn")}
                tooltip={t("navigator.action_delete_conn")}
                onPress={() => removeConnectionConfig(cid())}
              />
            </View>
          </View>
        )}
      </If>

      {/* Virtualized Tree */}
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
            return (
              <View class="flex-1 flex-row items-center gap-1.5" style={{ paddingLeft: indent }}>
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

                <If when={meta?.type === "connection" && Boolean(meta.connected)}>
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

      {/* Empty state */}
      <If when={connections().length === 0}>
        <View class="flex-1 items-center justify-center gap-2 px-5">
          <Icon name="database" size={24} tone="muted-foreground" />
          <Text class="text-center text-xs text-muted-foreground">
            {t("navigator.empty_title")}
          </Text>
          <Button
            variant="primary"
            size="xs"
            icon="plus"
            label={t("app.new_connection_cta")}
            onPress={openNewConnectionDialog}
          />
        </View>
      </If>
    </View>
  );
}
