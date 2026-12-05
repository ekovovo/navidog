import { Clipboard } from "nsh";
import { t } from "nsh/i18n";
import type { DataTableContextMenu } from "navidog-data-table";
import { showContextMenu } from "../../lib/contextMenu";
import { formatCellDisplay, type CellValue } from "../../lib/native";
import type { CopyFormat } from "./gridUtils";

export interface GridContextMenuParams {
  ev: DataTableContextMenu;
  rows: CellValue[][];
  editable: boolean;
  multiRows: number[];
  hasBatchPaste: boolean;
  onStartEdit: (row: number, col: number) => void;
  onSetNull: (row: number, col: number) => void;
  onSetEmpty: (row: number, col: number) => void;
  onInspectCell?: (row: number, col: number) => void;
  onCopy: (format: CopyFormat) => void;
  onPaste: () => void;
  onInsertRow?: () => void;
  onDuplicateRow?: (rowIndex: number) => void;
  onDeleteRows?: (rowIndices: number[]) => void;
}

/** Shows the native right-click context menu for DataGrid cells and rows. */
export function showGridContextMenu(p: GridContextMenuParams): void {
  const { ev, rows, editable, multiRows } = p;
  const row = ev.row;
  const col = ev.column;
  const hasCell = row != null && col != null && row >= 0 && row < rows.length;
  const targetRows =
    multiRows.length > 0 && row != null && multiRows.includes(row)
      ? multiRows
      : row != null
        ? [row]
        : [];

  showContextMenu(
    [
      hasCell && editable
        ? {
            label: t("ctx.edit_cell"),
            onSelect: () => p.onStartEdit(row!, col!),
          }
        : null,
      hasCell && editable
        ? {
            label: t("grid.set_null"),
            onSelect: () => p.onSetNull(row!, col!),
          }
        : null,
      hasCell && editable
        ? {
            label: 'Set ""',
            onSelect: () => p.onSetEmpty(row!, col!),
          }
        : null,
      hasCell && p.onInspectCell
        ? {
            label: t("grid.value_drawer_title"),
            onSelect: () => p.onInspectCell?.(row!, col!),
          }
        : null,
      hasCell ? { type: "separator" as const } : null,
      hasCell
        ? {
            label: t("ctx.copy_cell"),
            shortcut: "mod+c",
            onSelect: () => {
              const cell = rows[row!]?.[col!];
              void Clipboard.writeText(
                cell && cell.type !== "null" ? formatCellDisplay(cell) : "NULL",
              );
            },
          }
        : null,
      { label: t("grid.copy_tsv"), onSelect: () => p.onCopy("tsv") },
      { label: t("grid.copy_csv"), onSelect: () => p.onCopy("csv") },
      { label: t("grid.copy_json"), onSelect: () => p.onCopy("json") },
      { label: t("grid.copy_insert"), onSelect: () => p.onCopy("insert") },
      editable && p.hasBatchPaste
        ? {
            label: t("common.paste"),
            shortcut: "mod+v",
            onSelect: () => p.onPaste(),
          }
        : null,
      editable && (p.onInsertRow || p.onDuplicateRow || p.onDeleteRows)
        ? { type: "separator" as const }
        : null,
      editable && p.onInsertRow
        ? { label: t("ctx.insert_row"), onSelect: () => p.onInsertRow?.() }
        : null,
      editable && p.onDuplicateRow && row != null && row >= 0 && row < rows.length
        ? { label: t("ctx.duplicate_row"), onSelect: () => p.onDuplicateRow?.(row) }
        : null,
      editable && p.onDeleteRows && targetRows.length > 0
        ? {
            label: t("ctx.delete_selected_rows"),
            destructive: true,
            onSelect: () => p.onDeleteRows?.(targetRows),
          }
        : null,
    ],
    { x: ev.x, y: ev.y },
  );
}
