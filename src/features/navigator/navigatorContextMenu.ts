import { Clipboard } from "nsh";
import { t } from "nsh/i18n";
import { showContextMenu } from "../../lib/contextMenu";
import { nativeApi } from "../../lib/native";
import {
  activeConnectionId,
  activeDatabase,
  connectedStatus,
  connectToConnection,
  deleteSavedQueryFile,
  disconnectConnection,
  duplicateConnectionConfig,
  duplicateSavedQueryFile,
  getConnectionById,
  groupPathLabel,
  groups,
  isGroupDescendant,
  moveConnectionToGroup,
  moveGroupToGroup,
  openDesignerTab,
  openEditConnectionDialog,
  openMaintenanceTab,
  openObjectListTab,
  openQueryTabForConnection,
  openSavedQueryTab,
  openTableTab,
  refreshAllObjects,
  refreshDatabases,
  refreshSavedQueries,
  removeConnectionConfig,
  removeConnectionGroup,
} from "../../stores/connections";
import { openNewConnectionDialog } from "../../stores/workspace";
import { openCreateDatabaseDialog, openCreateSchemaDialog } from "../maintenance/MaintenanceView";
import type { NodeMeta, PendingConfirmAction } from "./navigatorTypes";

export interface NavigatorMenuCallbacks {
  onOpenGroupModal: (id: string, name: string, parentId?: string | null) => void;
  onOpenRenameQueryModal: (
    connectionId: string,
    database: string,
    schema: string | undefined,
    name: string,
  ) => void;
  onRequestConfirm: (action: PendingConfirmAction) => void;
}

/** Shows the native right-click menu for any Navigator tree node or empty canvas. */
export function showNavigatorContextMenu(
  meta: NodeMeta | undefined,
  pagePos: { x: number; y: number },
  cb: NavigatorMenuCallbacks,
): void {
  if (!meta) {
    showContextMenu(
      [
        { label: t("app.new_connection_cta"), onSelect: openNewConnectionDialog },
        { label: t("ctx.new_group"), onSelect: () => cb.onOpenGroupModal("", "") },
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
    const grpObj = groups().find((g) => g.id === gid);
    const validTargets = groups().filter((g) => g.id !== gid && !isGroupDescendant(g.id, gid));
    showContextMenu(
      [
        { label: t("app.new_connection_cta"), onSelect: openNewConnectionDialog },
        { label: t("ctx.new_group"), onSelect: () => cb.onOpenGroupModal("", "", gid) },
        { type: "separator" },
        validTargets.length > 0
          ? {
              label: t("ctx.move_to_group"),
              submenu: [
                ...validTargets.map((g) => ({
                  label: groupPathLabel(g.id),
                  checked: (grpObj?.parentId ?? null) === g.id,
                  onSelect: () => {
                    moveGroupToGroup(gid, g.id);
                  },
                })),
                grpObj?.parentId ? { type: "separator" as const } : null,
                grpObj?.parentId
                  ? {
                      label: t("ctx.remove_from_group"),
                      onSelect: () => {
                        moveGroupToGroup(gid, null);
                      },
                    }
                  : null,
              ],
            }
          : null,
        grpObj?.parentId && validTargets.length === 0
          ? {
              label: t("ctx.remove_from_group"),
              onSelect: () => {
                moveGroupToGroup(gid, null);
              },
            }
          : null,
        { label: t("common.rename"), onSelect: () => cb.onOpenGroupModal(gid, meta.name) },
        {
          label: t("common.delete"),
          destructive: true,
          onSelect: () =>
            cb.onRequestConfirm({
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
        isConn ? { label: t("common.refresh"), onSelect: () => void refreshDatabases(cid) } : null,
        isConn ? { type: "separator" } : null,
        { label: t("navigator.action_edit_conn"), onSelect: () => openEditConnectionDialog(cid) },
        { label: t("ctx.duplicate_connection"), onSelect: () => duplicateConnectionConfig(cid) },
        groups().length > 0
          ? {
              label: t("ctx.move_to_group"),
              submenu: [
                ...groups().map((g) => ({
                  label: groupPathLabel(g.id),
                  checked: (cfg?.groupId ?? null) === g.id,
                  onSelect: () => {
                    moveConnectionToGroup(cid, g.id);
                  },
                })),
                cfg?.groupId ? { type: "separator" as const } : null,
                cfg?.groupId
                  ? {
                      label: t("ctx.remove_from_group"),
                      onSelect: () => {
                        moveConnectionToGroup(cid, null);
                      },
                    }
                  : null,
              ],
            }
          : null,
        cfg?.groupId && groups().length === 0
          ? {
              label: t("ctx.remove_from_group"),
              onSelect: () => {
                moveConnectionToGroup(cid, null);
              },
            }
          : null,
        { type: "separator" },
        {
          label: t("navigator.action_delete_conn"),
          destructive: true,
          onSelect: () =>
            cb.onRequestConfirm({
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
        { label: t("app.objects_tab"), onSelect: () => openObjectListTab(cid, db, sc, "table") },
        {
          label: t("menu.new_query"),
          onSelect: () =>
            openQueryTabForConnection(
              cid,
              db,
              undefined,
              cfg?.dialect === "postgres" ? sc : undefined,
            ),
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
        { label: t("common.refresh"), onSelect: () => void refreshAllObjects(cid, db, sc) },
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
        { label: t("app.objects_tab"), onSelect: () => openObjectListTab(cid, db, sc, kind) },
        { label: t("common.add"), onSelect: () => openDesignerTab(cid, kind, null, db, sc) },
        { type: "separator" },
        { label: t("common.refresh"), onSelect: () => void refreshAllObjects(cid, db, sc) },
      ],
      pagePos,
    );
    return;
  }

  if (meta.type === "queries-category" && meta.connectionId) {
    const cid = meta.connectionId;
    const db = meta.database ?? "default";
    const sc = meta.schema ?? null;
    showContextMenu(
      [
        {
          label: t("menu.new_query"),
          onSelect: () => openQueryTabForConnection(cid, db, undefined, sc),
        },
        {
          label: t("common.refresh"),
          onSelect: () => refreshSavedQueries(cid, db, sc),
        },
      ],
      pagePos,
    );
    return;
  }

  if (meta.type === "saved-query" && meta.connectionId) {
    const cid = meta.connectionId;
    const db = meta.database ?? "default";
    const sc = meta.schema;
    const name = meta.name;
    showContextMenu(
      [
        {
          label: t("common.open"),
          onSelect: () => openSavedQueryTab(cid, db, sc, name),
        },
        {
          label: t("common.rename"),
          onSelect: () => cb.onOpenRenameQueryModal(cid, db, sc, name),
        },
        {
          label: t("common.duplicate"),
          onSelect: () => duplicateSavedQueryFile(cid, db, sc, name),
        },
        { type: "separator" },
        {
          label: t("common.delete"),
          destructive: true,
          onSelect: () =>
            cb.onRequestConfirm({
              title: t("common.delete"),
              body: t("query.confirm_delete_query", { name }),
              confirmLabel: t("common.delete"),
              run: () => deleteSavedQueryFile(cid, db, sc, name),
            }),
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
          ? { label: t("navigator.action_open_table"), onSelect: () => openTableTab(cid, name, db, sc) }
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
        { label: t("ctx.copy_name"), onSelect: () => void Clipboard.writeText(name) },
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
            void nativeApi.objectDdl(cid, kind, name, db, sc).then((sql) => Clipboard.writeText(sql));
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
                cb.onRequestConfirm({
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
                cb.onRequestConfirm({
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
            cb.onRequestConfirm({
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
}
