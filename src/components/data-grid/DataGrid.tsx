import { cleanup, Clipboard, effect, signal, Text, View } from "nsh";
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
import {
  clearRowDetailForTab,
  inspectorActiveTab,
  isRowDetailOwner,
  openRowDetail,
  rowDetailTarget,
  updateRowDetailIfOwner,
  type RowDetailTarget,
} from "../../stores/connections";
import { settings } from "../../stores/settings";
import { isInspectorOpen } from "../../stores/workspace";
import { LoadingOverlay } from "../Badge";
import { Icon } from "../Icon";
import { showColumnHeaderContextMenu, showGridContextMenu } from "./gridContextMenu";
import { GridToolbar } from "./GridToolbar";
import {
  buildCellText,
  classifyColumnType,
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
  connectionName?: string | null;
  database?: string | null;
  schema?: string | null;
  /** Optional unedited base rows so Row Details preserves original column types while editing. */
  originalRows?: CellValue[][];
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
  /** Optional controlled hidden column names (when omitted, DataGrid manages locally). */
  hiddenColumns?: ReadonlySet<string>;
  onHiddenColumnsChange?: (next: Set<string>) => void;
  class?: string;
}

let nextGridScopeSeq = 1;

/**
 * Database DataGrid over the custom Rust `navidog-data-table` extension.
 * Renders the inline field editor on `DataTable`'s floating overlay layer above `hit_layer`,
 * so single-clicks inside the active editor move the caret naturally instead of exiting edit mode.
 */
export function DataGrid(props: DataGridProps) {
  const scopeId = `grid-${nextGridScopeSeq++}`;
  let tableRef: DataTableRef | undefined;
  const selection = signal<DataTableSelection | null>(null);
  const multiRows = signal<number[]>([]);
  const editingCell = signal<{ row: number; col: number } | null>(null);
  const editDraft = signal("");
  let skipNextBlurCommit = false;

  // GPUI-aligned column presentation state: type/comment header lines, freeze, hide, custom order
  const showType = signal(true);
  const showComment = signal(true);
  const frozenCols = signal<Set<string>>(new Set());
  const localHiddenCols = signal<Set<string>>(new Set());
  const customOrder = signal<string[] | null>(null);

  const hiddenCols = (): ReadonlySet<string> => props.hiddenColumns ?? localHiddenCols();
  const setHiddenCols = (next: Set<string>) => {
    if (props.onHiddenColumnsChange) props.onHiddenColumnsChange(next);
    else localHiddenCols.set(next);
  };

  interface DisplayColEntry {
    col: ResultColumn;
    origIdx: number;
  }

  /** Visible columns in current display order (pinned/frozen first, respecting hidden & custom order). */
  const displayColumns = (): DisplayColEntry[] => {
    const hidden = hiddenCols();
    const frozen = frozenCols();
    const entries: DisplayColEntry[] = props.columns
      .map((col, origIdx) => ({ col, origIdx }))
      .filter((e) => !hidden.has(e.col.name));
    const order = customOrder();
    if (order && order.length > 0) {
      const rank = new Map(order.map((name, i) => [name, i]));
      entries.sort((a, b) => (rank.get(a.col.name) ?? 99999) - (rank.get(b.col.name) ?? 99999));
    }
    if (frozen.size > 0) {
      const pinned = entries.filter((e) => frozen.has(e.col.name));
      const rest = entries.filter((e) => !frozen.has(e.col.name));
      return [...pinned, ...rest];
    }
    return entries;
  };

  const origColIndex = (displayCol: number): number =>
    displayColumns()[displayCol]?.origIdx ?? displayCol;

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

  const tableColumns = (): DataTableColumn[] => {
    const frozen = frozenCols();
    return displayColumns().map(({ col }) => ({
      key: col.name,
      title: col.name,
      width: estimateColumnWidth(col),
      minWidth: 72,
      maxWidth: 520,
      align: isNumericType(col.dataType) ? "end" : "start",
      fixed: frozen.has(col.name) ? ("left" as const) : undefined,
      sortable: Boolean(props.onSortsChange),
      resizable: true,
    }));
  };

  const tableRows = (): Record<string, string>[] => {
    const disp = displayColumns();
    return props.rows.map((row) => {
      const obj: Record<string, string> = {};
      for (const { col, origIdx } of disp) {
        obj[col.name] = buildCellText(row[origIdx]);
      }
      return obj;
    });
  };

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
    const disp = displayColumns();
    for (let r = 0; r < props.rows.length; r++) {
      const row = props.rows[r];
      for (let d = 0; d < disp.length; d++) {
        const origIdx = disp[d].origIdx;
        const isNull = row[origIdx]?.type === "null";
        const isDirty = dirty?.has(`${r}:${origIdx}`) ?? false;
        if (isNull && isDirty) {
          out.push({ row: r, column: d, class: "bg-dirty/80 text-muted-foreground/70 italic" });
        } else if (isDirty) {
          out.push({ row: r, column: d, class: "bg-dirty/80 font-medium" });
        } else if (isNull) {
          out.push({ row: r, column: d, class: "text-muted-foreground/70 italic" });
        }
      }
    }
    return out;
  };

  const startEditing = (row: number, displayCol: number) => {
    if (!props.editable) return;
    const disp = displayColumns();
    if (row < 0 || row >= props.rows.length || displayCol < 0 || displayCol >= disp.length) return;
    skipNextBlurCommit = false;
    const cell = props.rows[row]?.[disp[displayCol].origIdx];
    editDraft.set(cell && cell.type !== "null" ? formatCellDisplay(cell) : "");
    editingCell.set({ row, col: displayCol });
  };

  const cancelEditing = () => {
    skipNextBlurCommit = true;
    editingCell.set(null);
  };

  const commitEdit = (advance: "stay" | "right" | "left" | "down" | "up" = "stay") => {
    const target = editingCell();
    if (!target) return;
    const disp = displayColumns();
    const origIdx = origColIndex(target.col);
    const existing = props.rows[target.row]?.[origIdx];
    const origText = existing && existing.type !== "null" ? formatCellDisplay(existing) : "";
    const draft = editDraft();
    if (draft !== origText || (existing?.type === "null" && draft.length > 0)) {
      props.onCellEdit?.(target.row, origIdx, parseInlineValue(draft, existing));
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
        disp.length,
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

  const setCellNull = (row: number, displayCol: number) => {
    if (!props.editable) return;
    skipNextBlurCommit = true;
    props.onCellEdit?.(row, origColIndex(displayCol), { type: "null" });
    if (editingCell()?.row === row && editingCell()?.col === displayCol) editingCell.set(null);
  };

  const selectedBounds = (): { rowIndices: number[]; colIndices: number[] } => {
    const sel = selection();
    const extraRows = multiRows();
    const disp = displayColumns();
    const allDisplayCols = disp.map((_, i) => i);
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
      return { rowIndices: [...extraRows].sort((a, b) => a - b), colIndices: allDisplayCols };
    }
    if (sel?.row != null && sel.column != null) {
      return { rowIndices: [sel.row], colIndices: [sel.column] };
    }
    if (sel?.row != null) return { rowIndices: [sel.row], colIndices: allDisplayCols };
    if (sel?.column != null) return { rowIndices: props.rows.map((_, i) => i), colIndices: [sel.column] };
    return { rowIndices: props.rows.map((_, i) => i), colIndices: allDisplayCols };
  };

  const copySelection = (format: CopyFormat) => {
    const { rowIndices, colIndices } = selectedBounds();
    if (rowIndices.length === 0 || colIndices.length === 0) return;
    const disp = displayColumns();
    const cols = colIndices.map((c) => disp[c]?.col.name ?? `col_${c}`);
    const matrix: Array<Array<string | null>> = rowIndices.map((r) =>
      colIndices.map((c) => {
        const origIdx = disp[c]?.origIdx ?? c;
        const cell = props.rows[r]?.[origIdx];
        return !cell || cell.type === "null" ? null : formatCellDisplay(cell);
      }),
    );
    const colsJson = JSON.stringify(cols);
    const rowsJson = JSON.stringify(matrix);
    const out =
      format === "tsv"
        ? DataGridOps.formatTsv(colsJson, rowsJson, rowIndices.length > 1 || colIndices.length > 1)
        : format === "csv"
          ? DataGridOps.formatCsv(colsJson, rowsJson, rowIndices.length > 1 || colIndices.length > 1)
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
    const disp = displayColumns();
    const anchorRow = sel?.range?.start.row ?? sel?.row ?? 0;
    const anchorCol = sel?.range?.start.column ?? sel?.column ?? 0;
    const patches = JSON.parse(
      DataGridOps.parsePasteTsv(text, anchorRow, anchorCol, disp.length, true),
    ) as Array<{ row: number; col: number; text: string | null }>;
    const mapped = patches
      .filter((p) => p.col >= 0 && p.col < disp.length)
      .map((p) => ({ row: p.row, col: disp[p.col].origIdx, text: p.text }));
    if (mapped.length > 0) props.onBatchPaste(mapped);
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

  /**
   * Returns the row index when the current selection spans exactly one row
   * (single cell, single-row multi-cell range, or single row selection); null otherwise.
   */
  const singleSelectedRowIndex = (): number | null => {
    const sel = selection();
    const multi = multiRows();
    const rowsLen = props.rows.length;
    let idx: number | null = null;
    if (sel?.range) {
      if (sel.range.start.row !== sel.range.end.row) return null;
      idx = sel.range.start.row;
    } else if (multi.length > 1) {
      return null;
    } else if (multi.length === 1) {
      idx = multi[0];
    } else if (sel?.row != null) {
      idx = sel.row;
    }
    return idx !== null && idx >= 0 && idx < rowsLen ? idx : null;
  };

  const buildRowDetail = (rowIdx: number): RowDetailTarget | null => {
    const values = props.rows[rowIdx];
    if (!values || props.columns.length === 0) return null;
    const dirtyCols = new Set<number>();
    const dirtyCells = props.stagedVisuals?.dirtyCells;
    if (dirtyCells) {
      for (let c = 0; c < props.columns.length; c++) {
        if (dirtyCells.has(`${rowIdx}:${c}`)) dirtyCols.add(c);
      }
    }
    const deleted = props.stagedVisuals?.deletedRows.has(rowIdx) ?? false;
    return {
      tabId: scopeId,
      tableName: props.tableName ?? t("grid.row_details"),
      connectionName: props.connectionName ?? null,
      database: props.database ?? null,
      schema: props.schema ?? null,
      rowIndex: rowIdx,
      columns: props.columns,
      values,
      originalValues: props.originalRows?.[rowIdx],
      dirtyColumns: dirtyCols,
      editable: Boolean(props.editable && props.onCellEdit) && !deleted,
      onEditCell: (colIdx, val) => props.onCellEdit?.(rowIdx, colIdx, val),
    };
  };

  const rowDetailLinked = signal(false);

  const openRowDetailsForRow = (rowIdx: number) => {
    const detail = buildRowDetail(rowIdx);
    if (!detail) return;
    rowDetailLinked.set(true);
    openRowDetail(detail);
  };

  const isRowDetailActive = () =>
    isInspectorOpen() &&
    inspectorActiveTab() === "row" &&
    rowDetailTarget()?.tabId === scopeId;

  // Keep the Inspector Row Details tab live-synced while this grid owns it.
  effect(() => {
    if (!rowDetailLinked()) return;
    if (!isRowDetailOwner(scopeId)) {
      rowDetailLinked.set(false);
      return;
    }
    const rowIdx = singleSelectedRowIndex();
    if (rowIdx === null) {
      rowDetailLinked.set(false);
      clearRowDetailForTab(scopeId);
      return;
    }
    const next = buildRowDetail(rowIdx);
    if (next) updateRowDetailIfOwner(next);
  });

  cleanup(() => {
    rowDetailLinked.set(false);
    clearRowDetailForTab(scopeId);
  });

  return (
    <View class={`flex-1 bg-background ${props.class ?? ""}`}>
      <GridToolbar
        rowCount={props.rows.length}
        columnCount={displayColumns().length}
        columns={displayColumns().map((d) => d.col)}
        selection={selection()}
        singleSelectedRow={singleSelectedRowIndex()}
        rowDetailActive={isRowDetailActive()}
        editingCell={editingCell()}
        editable={Boolean(props.editable)}
        canInspect={Boolean(props.onInspectCell)}
        canPaste={Boolean(props.onBatchPaste)}
        onSetNull={setCellNull}
        onCancelEdit={cancelEditing}
        onInspect={(r, c) => props.onInspectCell?.(r, origColIndex(c))}
        onOpenRowDetails={openRowDetailsForRow}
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
          headerCellSelected: "bg-primary/18 text-primary",
          row: "border-b border-hairline/50",
          rowOdd: "bg-surface-subtle/40",
          rowHover: "bg-accent/35",
          rowSelected: "bg-primary/14",
          cell: "border-r border-hairline/50 px-2 font-mono text-foreground",
          cellSelected: "bg-primary/16",
          cellColumnSelected: "bg-primary/14",
          rowHeader: "border-r border-hairline bg-surface-subtle/60 font-mono text-[11px] text-muted-foreground",
          rowHeaderHighlighted: "bg-primary/15 text-foreground",
          rowHeaderCorner: "border-r border-b border-hairline bg-surface-subtle/90",
          selectionFill: "bg-primary/14",
          selectionOutline: "border border-primary",
        }}
        renderHeaderCell={(header) => {
          const entry = displayColumns()[header.column];
          const col = entry?.col;
          const sortInfo = sortLookup().get(header.key);
          const typeVis = classifyColumnType(col?.dataType ?? "");
          const commentText = col?.comment?.trim() || "";
          const titleLine =
            !showType() && showComment() && commentText
              ? `${header.title}  ${commentText}`
              : header.title;
          const typeLine = (() => {
            const ty = col?.dataType ?? "";
            if (!showComment() || !commentText) return ty;
            return ty ? `${ty}  ${commentText}` : commentText;
          })();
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
                  <Text
                    class={`truncate text-[11.5px] font-semibold ${
                      header.selected ? "text-primary" : "text-foreground"
                    }`}
                  >
                    {titleLine}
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
              <If when={showType() && Boolean(typeLine)}>
                <View class="flex-row items-center gap-1 overflow-hidden">
                  <Icon
                    name={typeVis.icon}
                    size={10}
                    class={typeVis.textClass}
                  />
                  <Text class={`truncate font-mono text-[10px] ${typeVis.textClass}`}>
                    {typeLine}
                  </Text>
                </View>
              </If>
            </View>
          );
        }}
        renderCell={(cell) => {
          const entry = () => displayColumns()[cell.column];
          const rawCell = () => {
            const origIdx = entry()?.origIdx ?? cell.column;
            return props.rows[cell.row]?.[origIdx];
          };
          const isNull = () => rawCell()?.type === "null";
          const numeric = isNumericType(entry()?.col.dataType ?? "");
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
          if (!sel || sel.row == null) {
            // Column selection or cleared selection must drop stale row multi-selection
            // so copy/toolbar actions target the selected column rather than an old row.
            multiRows.set([]);
          } else if (sel.range) {
            const rMin = Math.min(sel.range.start.row, sel.range.end.row);
            const rMax = Math.max(sel.range.start.row, sel.range.end.row);
            const span: number[] = [];
            for (let r = rMin; r <= rMax; r++) span.push(r);
            multiRows.set(span);
          } else if (multiRows().length <= 1) {
            multiRows.set([sel.row]);
          }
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
          const entry = displayColumns()[ev.column];
          if (!entry) return;
          if (ev.clicks >= 2 && tableRef) {
            void tableRef.fitColumn(entry.col.name);
            return;
          }
          if (props.onSortsChange && ev.shift) handleSortToggle(entry.col.name, true);
        }}
        onColumnMove={({ from, to }) => {
          const names = displayColumns().map((d) => d.col.name);
          if (from < 0 || from >= names.length || to < 0 || to >= names.length) return;
          const [moved] = names.splice(from, 1);
          names.splice(to, 0, moved);
          const hiddenList = props.columns
            .map((c) => c.name)
            .filter((n) => !names.includes(n));
          customOrder.set([...names, ...hiddenList]);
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
              props.onInspectCell?.(target.row, origColIndex(target.column));
            }
          }
        }}
        onRowActivate={({ row }) => {
          const col = selection()?.column ?? 0;
          if (props.editable) {
            startEditing(row, col);
          } else {
            props.onInspectCell?.(row, origColIndex(col));
          }
        }}
        onContextMenu={(ev) => {
          props.onContextMenu?.(ev);
          // Header right-click (`row == null && column != null`) -> GPUI column header menu
          if (ev.row == null && ev.column != null) {
            const disp = displayColumns();
            const entry = disp[ev.column];
            if (!entry) return;
            const colName = entry.col.name;
            const frozen = frozenCols();
            const atDefaultOrder =
              customOrder() === null && hiddenCols().size === 0 && frozen.size === 0;
            showColumnHeaderContextMenu({
              x: ev.x,
              y: ev.y,
              columnName: colName,
              showType: showType(),
              showComment: showComment(),
              frozen: frozen.has(colName),
              anyFrozen: frozen.size > 0,
              canHide: disp.length > 1,
              atDefaultOrder,
              onSelectColumn: () => {
                multiRows.set([]);
                tableRef?.select({ column: ev.column! });
                tableRef?.focus();
              },
              onCopyFieldName: () => {
                void Clipboard.writeText(colName);
              },
              onToggleShowType: () => showType.update((v) => !v),
              onToggleShowComment: () => showComment.update((v) => !v),
              onHideColumn: () => {
                if (disp.length <= 1) return;
                const next = new Set(hiddenCols());
                next.add(colName);
                setHiddenCols(next);
              },
              onFreezeThrough: () => {
                const next = new Set<string>();
                for (let i = 0; i <= ev.column!; i++) {
                  const name = disp[i]?.col.name;
                  if (name) next.add(name);
                }
                frozenCols.set(next);
              },
              onFreezeColumn: () => {
                frozenCols.update((prev) => {
                  const next = new Set(prev);
                  next.add(colName);
                  return next;
                });
              },
              onUnfreezeAll: () => frozenCols.set(new Set()),
              onRestoreOrder: () => {
                customOrder.set(null);
                frozenCols.set(new Set());
                setHiddenCols(new Set());
              },
            });
            return;
          }

          const origCol = ev.column != null ? origColIndex(ev.column) : null;
          showGridContextMenu({
            ev: { ...ev, column: origCol },
            rows: props.rows,
            editable: Boolean(props.editable),
            multiRows: multiRows(),
            hasBatchPaste: Boolean(props.onBatchPaste),
            onStartEdit: (r) => {
              if (ev.column != null) startEditing(r, ev.column);
            },
            onSetNull: (r) => {
              if (ev.column != null) setCellNull(r, ev.column);
            },
            onInspectCell: props.onInspectCell
              ? (r, c) => props.onInspectCell?.(r, c)
              : undefined,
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
