import { Clipboard } from "nsh";
import { t } from "nsh/i18n";
import { showContextMenu } from "../../lib/contextMenu";
import { nativeApi, type ObjectSummary } from "../../lib/native";
import {
  openDesignerTab,
  openMaintenanceTab,
  openQueryTabForConnection,
} from "../../stores/connections";

export interface ObjectRowMenuParams {
  obj: ObjectSummary;
  connId: string;
  db: string | null;
  schema: string | null;
  pagePos: { x: number; y: number };
  onOpen: (obj: ObjectSummary) => void;
  onStartRename: (obj: ObjectSummary) => void;
  onStartDuplicate: (obj: ObjectSummary) => void;
  onRequestConfirm: (action: "drop" | "truncate" | "empty") => void;
}

/** Shows the native right-click context menu for a row inside ObjectListView. */
export function showObjectRowContextMenu(p: ObjectRowMenuParams): void {
  const { obj, connId, db, schema: sc, pagePos } = p;
  const isTable = obj.kind === "table";
  const isTableOrView = obj.kind === "table" || obj.kind === "view";

  showContextMenu(
    [
      isTableOrView ? { label: t("navigator.action_open_table"), onSelect: () => p.onOpen(obj) } : null,
      {
        label: t("navigator.action_design_table"),
        onSelect: () => openDesignerTab(connId, obj.kind, obj.name, db, sc),
      },
      isTableOrView
        ? {
            label: t("menu.new_query"),
            onSelect: () =>
              openQueryTabForConnection(
                connId,
                db,
                `SELECT * FROM ${sc ? `"${sc}".` : ""}"${obj.name}" LIMIT 100;`,
              ),
          }
        : null,
      { type: "separator" },
      { label: t("ctx.copy_name"), onSelect: () => void Clipboard.writeText(obj.name) },
      isTableOrView
        ? {
            label: t("ctx.copy_select"),
            onSelect: () =>
              void Clipboard.writeText(`SELECT * FROM ${sc ? `"${sc}".` : ""}"${obj.name}";`),
          }
        : null,
      {
        label: t("ctx.copy_ddl"),
        onSelect: () => {
          void nativeApi
            .objectDdl(connId, obj.kind, obj.name, db, sc)
            .then((sql) => Clipboard.writeText(sql));
        },
      },
      { type: "separator" },
      isTable
        ? { label: t("common.duplicate"), onSelect: () => p.onStartDuplicate(obj) }
        : null,
      { label: t("common.rename"), onSelect: () => p.onStartRename(obj) },
      isTable
        ? {
            label: t("navigator.action_maintain"),
            onSelect: () => openMaintenanceTab(connId, obj.name, db, sc),
          }
        : null,
      isTable
        ? {
            label: t("navigator.action_truncate_table"),
            destructive: true,
            onSelect: () => p.onRequestConfirm("truncate"),
          }
        : null,
      isTable
        ? {
            label: t("ctx.empty_table"),
            destructive: true,
            onSelect: () => p.onRequestConfirm("empty"),
          }
        : null,
      { type: "separator" },
      {
        label: t("common.delete"),
        destructive: true,
        onSelect: () => p.onRequestConfirm("drop"),
      },
    ],
    pagePos,
  );
}
