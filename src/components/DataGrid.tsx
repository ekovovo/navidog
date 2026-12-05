import { Clipboard, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { signal } from "nsh";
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
} from "../lib/native";
import { settings } from "../stores/settings";
import { Button, IconButton } from "./Button";
import { Icon } from "./Icon";
import { TextInput } from "./Input";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "./Menu";

export interface StagedRowVisuals {
  /** Data row indices marked for deletion. */
  deletedRows: Set<number>;
  /** Data row indices newly inserted locally. */
  insertedRows: Set<number>;
  /** Set of `"row:col"` keys with locally modified values. */
  dirtyCells: Set<string>;
}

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
  onContextMenu?: (event: DataTableContextMenu) => void;
  class?: string;
}

export type CopyFormat = "tsv" | "csv" | "json" | "insert";

function estimateColumnWidth(col: ResultColumn): number {
  const base = Math.max(col.name.length * 8 + 44, 96);
  const ty = col.dataType.toLowerCase();
  if (ty.includes("int") || ty.includes("bool")) return Math.min(Math.max(base, 84), 160);
  if (ty.includes("text") || ty.includes("json") || ty.includes("char")) {
    return Math.min(Math.max(base, 148), 280);
  }
  if (ty.includes("date") || ty.includes("time")) return Math.min(Math.max(base, 160), 220);
  return Math.min(base, 220);
}

function isNumericType(dataType: string): boolean {
  const ty = dataType.toLowerCase();
  return (
    ty.includes("int") ||
    ty.includes("num") ||
    ty.includes("dec") ||
    ty.includes("float") ||
    ty.includes("double") ||
    ty.includes("real")
  );
}

function parseInlineValue(raw: string, existing?: CellValue): CellValue {
  if (existing?.type === "int" || existing?.type === "uint") {
    const n = Number(raw);
    if (raw.trim() !== "" && Number.isInteger(n)) return { type: existing.type, value: n };
  }
  if (existing?.type === "float") {
    const n = Number(raw);
    if (raw.trim() !== "" && Number.isFinite(n)) return { type: "float", value: n };
  }
  if (existing?.type === "bool") {
    const lower = raw.trim().toLowerCase();
    if (lower === "true" || lower === "1") return { type: "bool", value: true };
    if (lower === "false" || lower === "0") return { type: "bool", value: false };
  }
  if (existing?.type === "json") {
    return { type: "json", value: raw };
  }
  return { type: "text", value: raw };
}

function normalizeSortDirection(dir: string): "asc" | "desc" {
  return dir === "descending" || dir === "desc" ? "desc" : "asc";
}

function toRustSortJson(sorts: SortSpec[]): string {
  return JSON.stringify(
    sorts.map((s) => ({
      column: s.column,
      direction: s.direction === "desc" ? "descending" : "ascending",
    })),
  );
}

/**
 * Database-oriented DataGrid wrapper over the custom Rust `navidog-data-table` extension.
 * Adds PK/FK column header badges, multi-column sort priority indicators, semantic cell states,
 * Cmd/Ctrl multi-row selection, inline edit bar with Tab/Enter navigation, and matrix copy/paste.
 */
export function DataGrid(props: DataGridProps) {
  let tableRef: DataTableRef | undefined;
  const selection = signal<DataTableSelection | null>(null);
  const multiRows = signal<number[]>([]);
  const editingCell = signal<{ row: number; col: number } | null>(null);
  const editDraft = signal("");

  const fontSize = () => settings().gridFontSize || 12;

  const sortLookup = () => {
    const map = new Map<string, { direction: "asc" | "desc"; priority: number }>();
    (props.sorts ?? []).forEach((s, idx) => {
      map.set(s.column, { direction: s.direction, priority: idx + 1 });
    });
    return map;
  };

  const tableColumns = (): DataTableColumn[] =>
    props.columns.map((col) => ({
      key: col.name,
      title: col.name,
      width: estimateColumnWidth(col),
      minWidth: 56,
      maxWidth: 640,
      sortable: !!props.onSortsChange,
      resizable: true,
      movable: true,
      align: isNumericType(col.dataType) ? "end" : "start",
      fitPadding: col.primaryKey || col.foreignKey ? 36 : 24,
    }));

  const tableRows = (): string[][] =>
    props.rows.map((row) => row.map((cell) => formatCellDisplay(cell)));

  const rowClasses = (): string[] => {
    const visuals = props.stagedVisuals;
    if (!visuals) return [];
    const selectedSet = new Set(multiRows());
    return props.rows.map((_, idx) => {
      if (visuals.deletedRows.has(idx)) return "bg-grid-deleted/70 opacity-60";
      if (visuals.insertedRows.has(idx)) return "bg-grid-inserted/70";
      if (selectedSet.has(idx)) return "bg-primary/12";
      return "";
    });
  };

  const cellClasses = (): DataTableCellClass[] => {
    const out: DataTableCellClass[] = [];
    const dirty = props.stagedVisuals?.dirtyCells;
    for (let r = 0; r < props.rows.length; r++) {
      const row = props.rows[r];
      for (let c = 0; c < row.length; c++) {
        const cell = row[c];
        const isNull = cell.type === "null";
        const isDirty = dirty?.has(`${r}:${c}`) ?? false;
        if (isNull && isDirty) {
          out.push({ row: r, column: c, class: "bg-grid-dirty/80 text-grid-null italic" });
        } else if (isDirty) {
          out.push({ row: r, column: c, class: "bg-grid-dirty/80 font-medium" });
        } else if (isNull) {
          out.push({ row: r, column: c, class: "text-grid-null italic" });
        }
      }
    }
    return out;
  };

  const startEditing = (row: number, col: number) => {
    if (!props.editable) return;
    if (row < 0 || row >= props.rows.length || col < 0 || col >= props.columns.length) return;
    const cell = props.rows[row]?.[col];
    editDraft.set(cell && cell.type !== "null" ? formatCellDisplay(cell) : "");
    editingCell.set({ row, col });
  };

  const commitEdit = (advance: "stay" | "right" | "left" | "down" | "up" = "stay") => {
    const target = editingCell();
    if (!target) return;
    const existing = props.rows[target.row]?.[target.col];
    const nextValue = parseInlineValue(editDraft(), existing);
    props.onCellEdit?.(target.row, target.col, nextValue);
    if (advance === "stay") {
      editingCell.set(null);
      return;
    }
    const nextCoord = JSON.parse(
      DataGridOps.nextEditCell(
        target.row,
        target.col,
        advance,
        props.rows.length,
        props.columns.length,
      ),
    ) as { row: number; col: number } | null;
    if (nextCoord) {
      tableRef?.select({ row: nextCoord.row, column: nextCoord.col });
      startEditing(nextCoord.row, nextCoord.col);
    } else {
      editingCell.set(null);
    }
  };

  const setEditingNull = () => {
    const target = editingCell();
    if (!target) return;
    props.onCellEdit?.(target.row, target.col, { type: "null" });
    editingCell.set(null);
  };

  const setEditingEmpty = () => {
    const target = editingCell();
    if (!target) return;
    props.onCellEdit?.(target.row, target.col, { type: "text", value: "" });
    editingCell.set(null);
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
      for (let r = rMin; r <= rMax; r++) rows.push(r);
      const cols: number[] = [];
      for (let c = cMin; c <= cMax; c++) cols.push(c);
      return { rowIndices: rows, colIndices: cols };
    }
    if (extraRows.length > 0) {
      return { rowIndices: [...extraRows].sort((a, b) => a - b), colIndices: allCols };
    }
    if (sel?.row != null && sel.column != null) {
      return { rowIndices: [sel.row], colIndices: [sel.column] };
    }
    if (sel?.row != null) {
      return { rowIndices: [sel.row], colIndices: allCols };
    }
    if (sel?.column != null) {
      return { rowIndices: props.rows.map((_, i) => i), colIndices: [sel.column] };
    }
    return { rowIndices: props.rows.map((_, i) => i), colIndices: allCols };
  };

  const copySelection = (format: CopyFormat) => {
    const { rowIndices, colIndices } = selectedBounds();
    if (rowIndices.length === 0 || colIndices.length === 0) return;
    const cols = colIndices.map((c) => props.columns[c]?.name ?? `col_${c}`);
    const matrix: Array<Array<string | null>> = rowIndices.map((r) =>
      colIndices.map((c) => {
        const cell = props.rows[r]?.[c];
        if (!cell || cell.type === "null") return null;
        return formatCellDisplay(cell);
      }),
    );
    const colsJson = JSON.stringify(cols);
    const rowsJson = JSON.stringify(matrix);
    let out = "";
    if (format === "tsv") {
      out = DataGridOps.formatTsv(colsJson, rowsJson, rowIndices.length > 1 || colIndices.length > 1);
    } else if (format === "csv") {
      out = DataGridOps.formatCsv(colsJson, rowsJson, true);
    } else if (format === "json") {
      out = DataGridOps.formatJson(colsJson, rowsJson);
    } else {
      out = DataGridOps.formatInsertSql(
        props.dialect ?? "sqlite",
        props.tableName ?? "table",
        colsJson,
        rowsJson,
      );
    }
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
    if (patches.length > 0) {
      props.onBatchPaste(patches);
    }
  };

  const handleSortToggle = (columnKey: string, additive: boolean) => {
    if (!props.onSortsChange) return;
    const raw = DataGridOps.toggleMultiSort(toRustSortJson(props.sorts ?? []), columnKey, additive);
    const parsed = JSON.parse(raw) as Array<{ column: string; direction: string }>;
    props.onSortsChange(
      parsed.map((s) => ({
        column: s.column,
        direction: normalizeSortDirection(s.direction),
      })),
    );
  };

  const primarySort = () => {
    const first = props.sorts?.[0];
    if (!first) return null;
    return {
      key: first.column,
      direction: first.direction === "desc" ? ("descending" as const) : ("ascending" as const),
    };
  };

  return (
    <View class={`flex-1 bg-background ${props.class ?? ""}`}>
      {/* Inline editor bar when a cell is actively being edited */}
      <If when={editingCell()}>
        {(target) => {
          const colMeta = () => props.columns[target().col];
          return (
            <View class="flex-row items-center gap-2 border-b border-primary/40 bg-surface-subtle px-3 py-1.5">
              <View class="flex-row items-center gap-1 rounded bg-muted px-1.5 py-0.5">
                <Text class="font-mono text-[11px] font-medium text-foreground">
                  {colMeta()?.name ?? `col_${target().col}`}
                </Text>
                <Text class="font-mono text-[10px] text-muted-foreground">
                  #{target().row + 1}
                </Text>
              </View>
              <TextInput
                value={editDraft()}
                onChange={(v) => editDraft.set(v)}
                onSubmit={() => commitEdit("down")}
                monospace
                class="flex-1"
                placeholder={t("grid.null_label")}
              />
              <Button size="xs" variant="ghost" label={t("grid.set_null")} onPress={setEditingNull} />
              <Button size="xs" variant="ghost" label='""' onPress={setEditingEmpty} />
              <Button size="xs" variant="outline" label="Tab →" onPress={() => commitEdit("right")} />
              <Button size="xs" variant="primary" label={t("common.ok")} onPress={() => commitEdit("stay")} />
              <IconButton
                icon="x"
                size="xs"
                accessibilityLabel={t("common.cancel")}
                onPress={() => editingCell.set(null)}
              />
            </View>
          );
        }}
      </If>

      {/* Subtle grid utility bar for copy/paste & active cell inspection */}
      <View class="flex-row items-center justify-between border-b border-border/60 bg-surface-subtle/60 px-2.5 py-1">
        <View class="flex-row items-center gap-2">
          <Text class="font-mono text-[11px] text-muted-foreground">
            {selection()?.row != null
              ? `Row ${selection()!.row! + 1}${
                  selection()?.column != null
                    ? ` · ${props.columns[selection()!.column!]?.name ?? ""}`
                    : ""
                }`
              : `${props.rows.length} × ${props.columns.length}`}
          </Text>
          <If when={multiRows().length > 1}>
            <Text class="text-[11px] font-medium text-primary">
              ({multiRows().length} rows selected)
            </Text>
          </If>
        </View>
        <View class="flex-row items-center gap-1">
          <If when={props.editable && selection()?.row != null && selection()?.column != null}>
            <Button
              size="xs"
              variant="ghost"
              icon="edit"
              label={t("common.edit")}
              onPress={() => {
                const sel = selection();
                if (sel?.row != null && sel.column != null) startEditing(sel.row, sel.column);
              }}
            />
          </If>
          <If when={props.onInspectCell && selection()?.row != null && selection()?.column != null}>
            <Button
              size="xs"
              variant="ghost"
              icon="eye"
              label={t("grid.value_drawer_title")}
              onPress={() => {
                const sel = selection();
                if (sel?.row != null && sel.column != null) {
                  props.onInspectCell?.(sel.row, sel.column);
                }
              }}
            />
          </If>
          <If when={props.editable && props.onBatchPaste}>
            <Button
              size="xs"
              variant="ghost"
              label={t("common.paste")}
              onPress={() => void pasteMatrixFromClipboard()}
            />
          </If>
          <DropdownMenu
            trigger={
              <Button size="xs" variant="ghost" icon="copy" label={t("common.copy")} />
            }
          >
            <DropdownMenuItem label={t("grid.copy_tsv")} onSelect={() => copySelection("tsv")} />
            <DropdownMenuItem label={t("grid.copy_csv")} onSelect={() => copySelection("csv")} />
            <DropdownMenuItem label={t("grid.copy_json")} onSelect={() => copySelection("json")} />
            <DropdownMenuSeparator />
            <DropdownMenuItem label={t("grid.copy_insert")} onSelect={() => copySelection("insert")} />
          </DropdownMenu>
        </View>
      </View>

      {/* Custom Rust DataTable */}
      <DataTable
        ref={(r) => {
          tableRef = r;
        }}
        class="flex-1"
        columns={tableColumns()}
        data={tableRows()}
        rowHeight={26}
        headerHeight={30}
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
        sort={primarySort()}
        rowClasses={rowClasses()}
        cellClasses={cellClasses()}
        classes={{
          root: "flex-1 bg-background",
          header: "border-b border-border bg-surface-subtle",
          headerCell: "border-r border-border/60 px-2 text-xs font-medium text-foreground",
          headerCellSorted: "bg-accent/50",
          row: "border-b border-border/40",
          rowOdd: "bg-surface-subtle/35",
          rowHover: "bg-accent/40",
          rowSelected: "bg-primary/12",
          cell: "border-r border-border/40 px-2 font-mono text-foreground",
          cellSelected: "bg-primary/16",
          rowHeader: "border-r border-border/60 bg-surface-subtle/70 font-mono text-[11px] text-muted-foreground",
          rowHeaderHighlighted: "bg-primary/15 text-foreground",
          rowHeaderCorner: "border-r border-b border-border/60 bg-surface-subtle",
          selectionFill: "bg-primary/14",
          selectionOutline: "border border-primary",
        }}
        renderHeaderCell={(header) => {
          const col = props.columns[header.column];
          const sortInfo = sortLookup().get(header.key);
          return (
            <View class="flex-1 flex-row items-center justify-between gap-1 overflow-hidden">
              <View class="flex-1 flex-row items-center gap-1 overflow-hidden">
                <If when={col?.primaryKey}>
                  <Icon name="key" size={11} tone="warning" />
                </If>
                <If when={!col?.primaryKey && col?.foreignKey}>
                  <Icon name="link" size={11} tone="primary" />
                </If>
                <Text class="truncate text-xs font-medium text-foreground">
                  {header.title}
                </Text>
              </View>
              <If when={sortInfo}>
                {(info) => (
                  <View class="flex-row items-center gap-0.5 rounded bg-primary/15 px-1 py-0.5">
                    <Text class="font-mono text-[10px] font-semibold text-primary">
                      {info().direction === "asc" ? "↑" : "↓"}
                      {(props.sorts?.length ?? 0) > 1 ? String(info().priority) : ""}
                    </Text>
                  </View>
                )}
              </If>
            </View>
          );
        }}
        onSelectionChange={({ selection: sel }) => {
          selection.set(sel);
          if (sel?.row != null && multiRows().length <= 1) {
            multiRows.set([sel.row]);
          }
          props.onSelectionChange?.(sel, multiRows());
        }}
        onRowPress={(ev) => {
          if (ev.platform || ev.control) {
            // Non-contiguous Cmd/Ctrl row toggle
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
          if (props.onSortsChange && ev.shift) {
            handleSortToggle(col.name, true);
          }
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
        onContextMenu={(ev) => props.onContextMenu?.(ev)}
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
