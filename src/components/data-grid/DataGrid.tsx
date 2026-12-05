import { Clipboard, signal, Text, View } from "nsh";
import { Input as BaseInput } from "nsh/base";
import { t } from "nsh/i18n";
import {
  DataGridOps,
  DataTable,
  type DataTableCellClass,
  type DataTableColumn,
  type DataTableContextMenu,
  type DataTableRef,
  type DataTableSelection,
} from "navidog-data-table";
import {
  formatCellDisplay,
  type CellValue,
  type Dialect,
  type ResultColumn,
  type SortSpec,
} from "../../lib/native";
import { settings } from "../../stores/settings";
import { LoadingOverlay } from "../Badge";
import { Icon } from "../Icon";
import { showGridContextMenu } from "./gridContextMenu";
import { GridToolbar } from "./GridToolbar";
import {
  buildCellText,
  estimateColumnWidth,
  isNumericType,
  normalizeSortDirection,
  parseInlineValue,
  toRustSortJson,
  type CopyFormat,
  type StagedRowVisuals,
} from "./gridUtils";

export type { CopyFormat, StagedRowVisuals } from "./gridUtils";

export interface DataGridProps {
  columns: ResultColumn[];
  rows: CellValue[][];
  dialect?: Dialect;
  tableName?: string;
  sorts?: SortSpec[];
  onSortsChange?: (next: SortSpec[]) => void;
  editable?: boolean;
  stagedVisuals?: StagedRowVisuals;
  loading?: boolean;
  emptyText?: string;
  onCellEdit?: (row: number, col: number, value: CellValue) => void;
  onBatchPaste?: (patches: Array<{ row: number; col: number; text: string | null }>) => void;
  onSelectionChange?: (selection: DataTableSelection | null, multiRows: number[]) => void;
  onInspectCell?: (row: number, col: number) => void;
  onInsertRow?: () => void;
  onDuplicateRow?: (rowIndex: number) => void;
  onDeleteRows?: (rowIndices: number[]) => void;
  onContextMenu?: (event: DataTableContextMenu) => void;
  class?: string;
}

/**
 * Database DataGrid over the custom Rust `navidog-data-table` extension.
 * Renders the inline field editor on `DataTable`'s floating overlay layer above `hit_layer`,
 * so single-clicks inside the active editor move the caret naturally instead of exiting edit mode.
 */
export function DataGrid(props: DataGridProps) {
  let tableRef: DataTableRef | undefined;
  const selection = signal<DataTableSelection | null>(null);
  const multiRows = signal<number[]>([]);
  const editingCell = signal<{ row: number; col: number } | null>(null);
  const editDraft = signal("");
  let skipNextBlurCommit = false;

  const fontSize = () => settings().gridFontSize || 12;

  const sortLookup = () => {
    const map = new Map<string, { direction: "asc" | "desc"; priority: number }>();
    (props.sorts ?? []).forEach((s, idx) => {
      map.set(s.column, { direction: s.direction, priority: idx + 1 });
    });
    return map;
  };

  const primarySort = () => {
    const first = props.sorts?.[0];
    if (!first) return null;
    return {
      key: first.column,
      direction: first.direction === "desc" ? ("descending" as const) : ("ascending" as const),
    };
  };

  const tableColumns = (): DataTableColumn[] =>
    props.columns.map((col) => ({
      key: col.name,
      title: col.name,
      width: estimateColumnWidth(col),
      minWidth: 72,
      maxWidth: 520,
      align: isNumericType(col.dataType) ? "end" : "start",
      sortable: Boolean(props.onSortsChange),
      resizable: true,
    }));

  const tableRows = (): Record<string, string>[] =>
    props.rows.map((row) => {
      const obj: Record<string, string> = {};
      for (let c = 0; c < props.columns.length; c++) {
        obj[props.columns[c].name] = buildCellText(row[c]);
      }
      return obj;
    });

  const rowClasses = (): string[] => {
    const visuals = props.stagedVisuals;
    if (!visuals) return [];
    return props.rows.map((_, r) => {
      if (visuals.deletedRows.has(r)) return "bg-deleted/70 opacity-60";
      if (visuals.insertedRows.has(r)) return "bg-inserted/70";
      return "";
    });
  };

  const cellClasses = (): DataTableCellClass[] => {
    const out: DataTableCellClass[] = [];
    const dirty = props.stagedVisuals?.dirtyCells;
    for (let r = 0; r < props.rows.length; r++) {
      const row = props.rows[r];
      for (let c = 0; c < row.length; c++) {
        const isNull = row[c]?.type === "null";
        const isDirty = dirty?.has(`${r}:${c}`) ?? false;
        if (isNull && isDirty) {
          out.push({ row: r, column: c, class: "bg-dirty/80 text-muted-foreground/70 italic" });
        } else if (isDirty) {
          out.push({ row: r, column: c, class: "bg-dirty/80 font-medium" });
        } else if (isNull) {
          out.push({ row: r, column: c, class: "text-muted-foreground/70 italic" });
        }
      }
    }
    return out;
  };

  const startEditing = (row: number, col: number) => {
    if (!props.editable) return;
    if (row < 0 || row >= props.rows.length || col < 0 || col >= props.columns.length) return;
    skipNextBlurCommit = false;
    const cell = props.rows[row]?.[col];
    editDraft.set(cell && cell.type !== "null" ? formatCellDisplay(cell) : "");
    editingCell.set({ row, col });
  };

  const cancelEditing = () => {
    skipNextBlurCommit = true;
    editingCell.set(null);
  };

  const commitEdit = (advance: "stay" | "right" | "left" | "down" | "up" = "stay") => {
    const target = editingCell();
    if (!target) return;
    const existing = props.rows[target.row]?.[target.col];
    const origText = existing && existing.type !== "null" ? formatCellDisplay(existing) : "";
    const draft = editDraft();
    if (draft !== origText || (existing?.type === "null" && draft.length > 0)) {
      props.onCellEdit?.(target.row, target.col, parseInlineValue(draft, existing));
    }
    if (advance === "stay") {
      skipNextBlurCommit = true;
      editingCell.set(null);
      return;
    }
    skipNextBlurCommit = true;
    const rustAdvance =
      advance === "right"
        ? "nextColumn"
        : advance === "left"
          ? "prevColumn"
          : advance === "down"
            ? "nextRow"
            : "prevRow";
    const nextCoord = JSON.parse(
      DataGridOps.nextEditCell(
        target.row,
        target.col,
        rustAdvance,
        props.rows.length,
        props.columns.length,
      ),
    ) as [number, number] | null;
    if (nextCoord) {
      const [nextRow, nextCol] = nextCoord;
      tableRef?.select({ row: nextRow, column: nextCol });
      startEditing(nextRow, nextCol);
    } else {
      editingCell.set(null);
    }
  };

  const setCellNull = (row: number, col: number) => {
    if (!props.editable) return;
    skipNextBlurCommit = true;
    props.onCellEdit?.(row, col, { type: "null" });
    if (editingCell()?.row === row && editingCell()?.col === col) editingCell.set(null);
  };

  const setCellEmpty = (row: number, col: number) => {
    if (!props.editable) return;
    skipNextBlurCommit = true;
    props.onCellEdit?.(row, col, { type: "text", value: "" });
    if (editingCell()?.row === row && editingCell()?.col === col) editingCell.set(null);
  };

  const selectedBounds = (): { rowIndices: number[]; colIndices: number[] } => {
    const sel = selection();
    const extraRows = multiRows();
    const allCols = props.columns.map((_, i) => i);
    if (sel?.range) {
      const rMin = Math.min(sel.range.start.row, sel.range.end.row);
      const rMax = Math.max(sel.range.start.row, sel.range.end.row);
      const cMin = Math.min(sel.range.start.column, sel.range.end.column);
      const cMax = Math.max(sel.range.start.column, sel.range.end.column);
      const rows: number[] = [];
      const cols: number[] = [];
      for (let r = rMin; r <= rMax; r++) rows.push(r);
      for (let c = cMin; c <= cMax; c++) cols.push(c);
      return { rowIndices: rows, colIndices: cols };
    }
    if (extraRows.length > 0) {
      return { rowIndices: [...extraRows].sort((a, b) => a - b), colIndices: allCols };
    }
    if (sel?.row != null && sel.column != null) {
      return { rowIndices: [sel.row], colIndices: [sel.column] };
    }
    if (sel?.row != null) return { rowIndices: [sel.row], colIndices: allCols };
    if (sel?.column != null) return { rowIndices: props.rows.map((_, i) => i), colIndices: [sel.column] };
    return { rowIndices: props.rows.map((_, i) => i), colIndices: allCols };
  };

  const copySelection = (format: CopyFormat) => {
    const { rowIndices, colIndices } = selectedBounds();
    if (rowIndices.length === 0 || colIndices.length === 0) return;
    const cols = colIndices.map((c) => props.columns[c]?.name ?? `col_${c}`);
    const matrix: Array<Array<string | null>> = rowIndices.map((r) =>
      colIndices.map((c) => {
        const cell = props.rows[r]?.[c];
        return !cell || cell.type === "null" ? null : formatCellDisplay(cell);
      }),
    );
    const colsJson = JSON.stringify(cols);
    const rowsJson = JSON.stringify(matrix);
    const out =
      format === "tsv"
        ? DataGridOps.formatTsv(colsJson, rowsJson, rowIndices.length > 1 || colIndices.length > 1)
        : format === "csv"
          ? DataGridOps.formatCsv(colsJson, rowsJson, true)
          : format === "json"
            ? DataGridOps.formatJson(colsJson, rowsJson)
            : DataGridOps.formatInsertSql(
                props.dialect ?? "sqlite",
                props.tableName ?? "table",
                colsJson,
                rowsJson,
              );
    void Clipboard.writeText(out);
  };

  const pasteMatrixFromClipboard = async () => {
    if (!props.editable || !props.onBatchPaste) return;
    const text = await Clipboard.readText();
    if (!text) return;
    const sel = selection();
    const anchorRow = sel?.range?.start.row ?? sel?.row ?? 0;
    const anchorCol = sel?.range?.start.column ?? sel?.column ?? 0;
    const patches = JSON.parse(
      DataGridOps.parsePasteTsv(text, anchorRow, anchorCol, props.columns.length, true),
    ) as Array<{ row: number; col: number; text: string | null }>;
    if (patches.length > 0) props.onBatchPaste(patches);
  };

  const handleSortToggle = (columnKey: string, additive: boolean) => {
    if (!props.onSortsChange) return;
    const raw = DataGridOps.toggleMultiSort(toRustSortJson(props.sorts ?? []), columnKey, additive);
    const parsed = JSON.parse(raw) as Array<{ column: string; direction: string }>;
    props.onSortsChange(
      parsed.map((s) => ({ column: s.column, direction: normalizeSortDirection(s.direction) })),
    );
  };

  const editingPos = () => {
    const ed = editingCell();
    return ed ? { row: ed.row, column: ed.col } : null;
  };

  return (
    <View class={`flex-1 bg-background ${props.class ?? ""}`}>
      <GridToolbar
        rowCount={props.rows.length}
        columnCount={props.columns.length}
        columns={props.columns}
        selection={selection()}
        editingCell={editingCell()}
        editable={Boolean(props.editable)}
        canInspect={Boolean(props.onInspectCell)}
        canPaste={Boolean(props.onBatchPaste)}
        onSetNull={setCellNull}
        onSetEmpty={setCellEmpty}
        onCancelEdit={cancelEditing}
        onInspect={(r, c) => props.onInspectCell?.(r, c)}
        onPaste={() => void pasteMatrixFromClipboard()}
        onCopy={copySelection}
      />

      <DataTable
        ref={(r) => {
          tableRef = r;
        }}
        class="flex-1"
        columns={tableColumns()}
        data={tableRows()}
        rowHeight={26}
        headerHeight={38}
        fontSize={fontSize()}
        stripe
        rowHeader
        rowSelectable
        columnSelectable
        cellSelectable
        cellRangeSelectable
        selectOnModifierPress={false}
        resizableColumns
        movableColumns
        loading={props.loading}
        loadingView={<LoadingOverlay label={t("app.loading")} />}
        sort={primarySort()}
        rowClasses={rowClasses()}
        cellClasses={cellClasses()}
        editingCell={editingPos()}
        renderEditor={(cell) => (
          <View
            testID="inline-cell-editor"
            class="flex-1 flex-row items-center border-[1.5px] border-primary bg-card px-2 shadow-sm"
            style={{ borderRadius: 4, borderCurve: "continuous" }}
          >
            <BaseInput
              value={editDraft()}
              autoFocus
              selectTextOnFocus
              submitBehavior="submit"
              accessibilityLabel={`Edit ${cell.key} row ${cell.row + 1}`}
              onChange={({ value }) => editDraft.set(value)}
              onSubmit={() => commitEdit("stay")}
              onBlur={() => {
                if (skipNextBlurCommit) {
                  skipNextBlurCommit = false;
                  return;
                }
                commitEdit("stay");
              }}
              onKeyPress={({ key }) => {
                if (key === "Escape") {
                  cancelEditing();
                } else if (key === "Tab") {
                  commitEdit("right");
                }
              }}
              class="h-full flex-1 bg-transparent font-mono text-foreground"
              style={{ fontSize: fontSize() }}
            />
          </View>
        )}
        classes={{
          root: "flex-1 bg-background",
          header: "border-b border-border/80 bg-surface-subtle/90",
          headerCell: "border-r border-hairline px-2 text-xs font-medium text-foreground",
          headerCellSorted: "bg-accent/50",
          row: "border-b border-hairline/50",
          rowOdd: "bg-surface-subtle/40",
          rowHover: "bg-accent/35",
          rowSelected: "bg-primary/14",
          cell: "border-r border-hairline/50 px-2 font-mono text-foreground",
          cellSelected: "bg-primary/16",
          rowHeader: "border-r border-hairline bg-surface-subtle/60 font-mono text-[11px] text-muted-foreground",
          rowHeaderHighlighted: "bg-primary/15 text-foreground",
          rowHeaderCorner: "border-r border-b border-hairline bg-surface-subtle/90",
          selectionFill: "bg-primary/14",
          selectionOutline: "border border-primary",
        }}
        renderHeaderCell={(header) => {
          const col = props.columns[header.column];
          const sortInfo = sortLookup().get(header.key);
          return (
            <View class="flex-1 justify-center overflow-hidden py-0.5">
              <View class="flex-row items-center justify-between gap-1">
                <View class="flex-1 flex-row items-center gap-1 overflow-hidden">
                  <If when={col?.primaryKey}>
                    <Icon name="key" size={10} tone="warning" />
                  </If>
                  <If when={!col?.primaryKey && col?.foreignKey}>
                    <Icon name="link" size={10} tone="primary" />
                  </If>
                  <Text class="truncate text-[11.5px] font-semibold text-foreground">
                    {header.title}
                  </Text>
                </View>
                <If when={sortInfo}>
                  {(info) => (
                    <View class="flex-row items-center gap-0.5 rounded bg-primary/15 px-1">
                      <Text class="font-mono text-[10px] font-semibold text-primary">
                        {info().direction === "asc" ? "↑" : "↓"}
                        {(props.sorts?.length ?? 0) > 1 ? String(info().priority) : ""}
                      </Text>
                    </View>
                  )}
                </If>
              </View>
              <If when={Boolean(col?.dataType)}>
                <Text class="truncate font-mono text-[10px] text-muted-foreground">
                  {col!.dataType}
                </Text>
              </If>
            </View>
          );
        }}
        renderCell={(cell) => {
          const rawCell = () => props.rows[cell.row]?.[cell.column];
          const isNull = () => rawCell()?.type === "null";
          const numeric = isNumericType(props.columns[cell.column]?.dataType ?? "");
          return (
            <View class={`flex-1 justify-center overflow-hidden ${numeric ? "items-end" : "items-start"}`}>
              <Text
                class={`truncate font-mono ${
                  isNull() ? "italic text-muted-foreground/70" : "text-foreground"
                }`}
                style={{ fontSize: fontSize(), fontVariant: numeric ? ["tabular-nums"] : undefined }}
              >
                {isNull() ? "NULL" : cell.text}
              </Text>
            </View>
          );
        }}
        onSelectionChange={({ selection: sel }) => {
          const curEdit = editingCell();
          if (curEdit && (sel?.row !== curEdit.row || sel?.column !== curEdit.col)) {
            commitEdit("stay");
          }
          selection.set(sel);
          if (sel?.row != null && multiRows().length <= 1) multiRows.set([sel.row]);
          props.onSelectionChange?.(sel, multiRows());
        }}
        onRowPress={(ev) => {
          if (ev.platform || ev.control) {
            multiRows.update((prev) =>
              prev.includes(ev.row) ? prev.filter((r) => r !== ev.row) : [...prev, ev.row],
            );
            props.onSelectionChange?.(selection(), multiRows());
          } else if (ev.shift && selection()?.row != null) {
            const start = Math.min(selection()!.row!, ev.row);
            const end = Math.max(selection()!.row!, ev.row);
            const span: number[] = [];
            for (let r = start; r <= end; r++) span.push(r);
            multiRows.set(span);
            props.onSelectionChange?.(selection(), span);
          } else {
            multiRows.set([ev.row]);
            props.onSelectionChange?.(selection(), [ev.row]);
          }
        }}
        onColumnPress={(ev) => {
          const col = props.columns[ev.column];
          if (!col) return;
          if (ev.clicks >= 2 && tableRef) {
            void tableRef.fitColumn(col.name);
            return;
          }
          if (props.onSortsChange && ev.shift) handleSortToggle(col.name, true);
        }}
        onSortChange={({ sort }) => {
          if (!props.onSortsChange) return;
          if (!sort) {
            props.onSortsChange([]);
            return;
          }
          handleSortToggle(sort.key, false);
        }}
        onDoublePress={({ target }) => {
          if (target.row != null && target.column != null) {
            if (props.editable) {
              startEditing(target.row, target.column);
            } else {
              props.onInspectCell?.(target.row, target.column);
            }
          }
        }}
        onRowActivate={({ row }) => {
          const col = selection()?.column ?? 0;
          if (props.editable) {
            startEditing(row, col);
          } else {
            props.onInspectCell?.(row, col);
          }
        }}
        onContextMenu={(ev) => {
          props.onContextMenu?.(ev);
          showGridContextMenu({
            ev,
            rows: props.rows,
            editable: Boolean(props.editable),
            multiRows: multiRows(),
            hasBatchPaste: Boolean(props.onBatchPaste),
            onStartEdit: startEditing,
            onSetNull: setCellNull,
            onSetEmpty: setCellEmpty,
            onInspectCell: props.onInspectCell,
            onCopy: copySelection,
            onPaste: () => void pasteMatrixFromClipboard(),
            onInsertRow: props.onInsertRow,
            onDuplicateRow: props.onDuplicateRow,
            onDeleteRows: props.onDeleteRows,
          });
        }}
        empty={
          <View class="flex-1 items-center justify-center p-8">
            <Text class="text-xs text-muted-foreground">
              {props.emptyText ?? t("common.no_results")}
            </Text>
          </View>
        }
      />
    </View>
  );
}
