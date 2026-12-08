import { cleanup, Clipboard, effect, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  DataGridOps,
  DataTable,
  type DataTableColumn,
  type DataTableContextMenu,
  type DataTableRef,
  type DataTableSelection,
} from "navidog-data-table";
import {
  nativeApi,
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
import { AppTooltip } from "../Overlay";
import { showColumnHeaderContextMenu, showGridContextMenu } from "./gridContextMenu";
import { GridToolbar } from "./GridToolbar";
import {
  classifyColumnType,
  estimateColumnWidth,
  isNumericType,
  normalizeSortDirection,
  toRustSortJson,
  type CopyFormat,
} from "./gridUtils";

export type { CopyFormat } from "./gridUtils";

export interface DatasetMutationSummary {
  rev: number;
  rowCount: number;
  pendingChanges: number;
}

export interface DataGridProps {
  /** In-process Rust `GridDataset` handle ID (zero-copy cell reads and native inline editing). */
  datasetId: number | null;
  /** External revision bumped whenever TSX invokes a Rust dataset mutation. */
  datasetRev?: number;
  /** Total visible rows (base + pending inserted) in the bound dataset. */
  rowCount: number;
  columns: ResultColumn[];
  dialect?: Dialect;
  tableName?: string;
  connectionName?: string | null;
  database?: string | null;
  schema?: string | null;
  sorts?: SortSpec[];
  onSortsChange?: (next: SortSpec[]) => void;
  editable?: boolean;
  loading?: boolean;
  emptyText?: string;
  onDatasetMutated?: (stats: DatasetMutationSummary) => void;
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
 * High-performance Database DataGrid backed directly by the in-process Rust `GridDataset`
 * and pure-Rust `navidog-data-table` cell renderer + native Rust inline cell editor.
 * Zero row arrays cross JSON or QuickJS during load, scroll, selection, or inline editing.
 */
export function DataGrid(props: DataGridProps) {
  const scopeId = `grid-${nextGridScopeSeq++}`;
  let tableRef: DataTableRef | undefined;
  const selection = signal<DataTableSelection | null>(null);
  const multiRows = signal<number[]>([]);
  const editingCell = signal<{ row: number; col: number } | null>(null);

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
    return displayColumns().map(({ col, origIdx }) => {
      const numeric = isNumericType(col.dataType);
      return {
        key: col.name,
        title: col.name,
        width: estimateColumnWidth(col),
        minWidth: 72,
        maxWidth: 520,
        align: numeric ? "end" : "start",
        fixed: frozen.has(col.name) ? ("left" as const) : undefined,
        sortable: Boolean(props.onSortsChange),
        resizable: true,
        dataIndex: origIdx,
        tabularNums: numeric,
      };
    });
  };

  const selectedBounds = (): { rowIndices: number[]; origColIndices: number[] } => {
    const sel = selection();
    const extraRows = multiRows();
    const disp = displayColumns();
    const allOrigCols = disp.map((d) => d.origIdx);
    const totalRows = props.rowCount;
    const allRowIndices = () => {
      const out: number[] = [];
      for (let r = 0; r < totalRows; r++) out.push(r);
      return out;
    };

    if (sel?.range) {
      const rMin = Math.min(sel.range.start.row, sel.range.end.row);
      const rMax = Math.max(sel.range.start.row, sel.range.end.row);
      const cMin = Math.min(sel.range.start.column, sel.range.end.column);
      const cMax = Math.max(sel.range.start.column, sel.range.end.column);
      const rows: number[] = [];
      const cols: number[] = [];
      for (let r = rMin; r <= rMax; r++) rows.push(r);
      for (let c = cMin; c <= cMax; c++) cols.push(disp[c]?.origIdx ?? c);
      return { rowIndices: rows, origColIndices: cols };
    }
    if (extraRows.length > 0) {
      return { rowIndices: [...extraRows].sort((a, b) => a - b), origColIndices: allOrigCols };
    }
    if (sel?.row != null && sel.column != null) {
      return { rowIndices: [sel.row], origColIndices: [origColIndex(sel.column)] };
    }
    if (sel?.row != null) return { rowIndices: [sel.row], origColIndices: allOrigCols };
    if (sel?.column != null) {
      return { rowIndices: allRowIndices(), origColIndices: [origColIndex(sel.column)] };
    }
    return { rowIndices: allRowIndices(), origColIndices: allOrigCols };
  };

  const copySelection = (format: CopyFormat) => {
    const dsId = props.datasetId;
    if (dsId == null) return;
    const { rowIndices, origColIndices } = selectedBounds();
    if (rowIndices.length === 0 || origColIndices.length === 0) return;
    const out = nativeApi.formatDatasetSelection(
      dsId,
      format,
      rowIndices,
      origColIndices,
      props.dialect ?? "sqlite",
      props.tableName ?? "table",
    );
    void Clipboard.writeText(out);
  };

  const copySingleCell = (row: number, origCol: number) => {
    const dsId = props.datasetId;
    if (dsId == null) return;
    const detail = nativeApi.getDatasetCellDetail(dsId, row, origCol);
    void Clipboard.writeText(detail ? detail.text : "NULL");
  };

  const pasteMatrixFromClipboard = async () => {
    const dsId = props.datasetId;
    if (!props.editable || dsId == null) return;
    const text = await Clipboard.readText();
    if (!text) return;
    // Revalidate after awaiting clipboard in case the grid switched datasets or became read-only.
    if (!props.editable || props.datasetId !== dsId) return;
    const sel = selection();
    const disp = displayColumns();
    const anchorRow = sel?.range?.start.row ?? sel?.row ?? 0;
    const anchorCol = sel?.range?.start.column ?? sel?.column ?? 0;
    const displayToOrig = disp.map((d) => d.origIdx);
    const stats = nativeApi.pasteDatasetTsv(dsId, text, anchorRow, anchorCol, displayToOrig, true);
    props.onDatasetMutated?.({
      rev: stats.rev,
      rowCount: stats.rowCount,
      pendingChanges: stats.pendingChanges,
    });
  };

  const handleSortToggle = (columnKey: string, additive: boolean) => {
    if (!props.onSortsChange) return;
    const raw = DataGridOps.toggleMultiSort(toRustSortJson(props.sorts ?? []), columnKey, additive);
    const parsed = JSON.parse(raw) as Array<{ column: string; direction: string }>;
    props.onSortsChange(
      parsed.map((s) => ({ column: s.column, direction: normalizeSortDirection(s.direction) })),
    );
  };

  /**
   * Returns the row index when the current selection spans exactly one row
   * (single cell, single-row multi-cell range, or single row selection); null otherwise.
   */
  const singleSelectedRowIndex = (): number | null => {
    const sel = selection();
    const multi = multiRows();
    const rowsLen = props.rowCount;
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
    const dsId = props.datasetId;
    if (dsId == null || props.columns.length === 0) return null;
    const snap = nativeApi.getDatasetRowSnapshot(dsId, rowIdx);
    if (!snap) return null;
    return {
      tabId: scopeId,
      tableName: props.tableName ?? t("grid.row_details"),
      connectionName: props.connectionName ?? null,
      database: props.database ?? null,
      schema: props.schema ?? null,
      rowIndex: rowIdx,
      columns: props.columns,
      values: snap.values,
      texts: snap.texts,
      originalValues: snap.originalValues ?? undefined,
      dirtyColumns: new Set<number>(snap.dirtyColumns),
      editable: Boolean(props.editable) && !snap.deleted,
      onEditCell: (colIdx, val) => {
        if (!props.editable) return;
        const stats = nativeApi.setDatasetCell(dsId, rowIdx, colIdx, val);
        props.onDatasetMutated?.({
          rev: stats.rev,
          rowCount: stats.rowCount,
          pendingChanges: stats.pendingChanges,
        });
      },
      onEditText: (colIdx, text) => {
        if (!props.editable) return;
        const stats = nativeApi.setDatasetCellInput(dsId, rowIdx, colIdx, text);
        props.onDatasetMutated?.({
          rev: stats.rev,
          rowCount: stats.rowCount,
          pendingChanges: stats.pendingChanges,
        });
      },
    };
  };

  const rowDetailLinked = signal(false);

  const openRowDetailsForRow = (rowIdx: number) => {
    const detail = buildRowDetail(rowIdx);
    if (!detail) return;
    lastRowDetailKey = `${props.datasetId ?? ""}:${props.datasetRev}:${rowIdx}:${Boolean(props.editable)}`;
    rowDetailLinked.set(true);
    openRowDetail(detail);
  };

  const isRowDetailActive = () =>
    isInspectorOpen() &&
    inspectorActiveTab() === "row" &&
    rowDetailTarget()?.tabId === scopeId;

  // Keep the Inspector Row Details tab live-synced while this grid owns it,
  // skipping duplicate snapshot fetches when `selection` and `multiRows` both fire in one click.
  let lastRowDetailKey: string | null = null;
  effect(() => {
    const dsId = props.datasetId;
    const rev = props.datasetRev;
    const editable = Boolean(props.editable);
    if (!rowDetailLinked()) {
      lastRowDetailKey = null;
      return;
    }
    if (!isRowDetailOwner(scopeId)) {
      lastRowDetailKey = null;
      rowDetailLinked.set(false);
      return;
    }
    const rowIdx = singleSelectedRowIndex();
    if (rowIdx === null) {
      lastRowDetailKey = null;
      rowDetailLinked.set(false);
      clearRowDetailForTab(scopeId);
      return;
    }
    const key = `${dsId ?? ""}:${rev}:${rowIdx}:${editable}`;
    if (key === lastRowDetailKey) return;
    lastRowDetailKey = key;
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
        rowCount={props.rowCount}
        columnCount={displayColumns().length}
        columns={displayColumns().map((d) => d.col)}
        selection={selection()}
        singleSelectedRow={singleSelectedRowIndex()}
        rowDetailActive={isRowDetailActive()}
        editingCell={editingCell()}
        editable={Boolean(props.editable)}
        canInspect={Boolean(props.onInspectCell)}
        canPaste={Boolean(props.editable && props.datasetId != null)}
        onSetNull={(r, c) => tableRef?.setCellNull(r, c)}
        onCancelEdit={() => tableRef?.cancelEdit()}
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
        datasetId={props.datasetId}
        datasetRev={props.datasetRev ?? 0}
        editable={Boolean(props.editable && props.datasetId != null)}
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
        classes={{
          root: "flex-1 bg-background",
          header: "border-b border-border/80 bg-surface-subtle/90",
          headerCell: "border-r border-hairline px-2 text-xs font-medium text-foreground",
          headerCellSorted: "bg-accent/50",
          headerCellSelected: "bg-primary/18 text-primary",
          sortIndicator: "rounded-[4px] hover:bg-accent active:bg-accent/80 transition-colors duration-120",
          sortAscending: "text-muted-foreground/45 selected:text-primary",
          sortDescending: "text-muted-foreground/45 selected:text-primary",
          row: "border-b border-hairline/50",
          rowOdd: "bg-surface-subtle/40",
          rowHover: "bg-accent/35",
          rowSelected: "bg-primary/14",
          rowDeleted: "bg-deleted/70 opacity-60",
          rowInserted: "bg-inserted/70",
          cell: "border-r border-hairline/50 px-2 font-mono text-foreground",
          cellNull: "italic text-muted-foreground/70",
          cellDirty: "bg-dirty/80 font-medium",
          cellSelected: "bg-primary/16",
          cellColumnSelected: "bg-primary/14",
          cellEditor: "border-[1.5px] border-primary bg-card px-2 shadow-sm rounded-[4px]",
          cellEditorInput: "bg-transparent font-mono text-foreground",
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
          const flags = [
            col?.primaryKey ? "PK" : null,
            !col?.primaryKey && col?.foreignKey ? "FK" : null,
            col && !col.nullable ? "NOT NULL" : null,
          ].filter(Boolean) as string[];
          const headerTooltip = (
            <AppTooltip>
              <View class="gap-1">
                <View class="flex-row flex-wrap items-center gap-1.5">
                  <Text class="text-[11.5px] font-semibold text-popover-foreground">
                    {header.title}
                  </Text>
                  {flags.map((flag) => (
                    <View class="rounded bg-muted px-1 py-0.5">
                      <Text class="font-mono text-[9.5px] font-medium text-muted-foreground">
                        {flag}
                      </Text>
                    </View>
                  ))}
                </View>
                {col?.dataType ? (
                  <Text class={`font-mono text-[10.5px] ${typeVis.textClass}`}>
                    {col.dataType}
                  </Text>
                ) : null}
                {commentText ? (
                  <Text class="text-[11px] text-muted-foreground">
                    {commentText}
                  </Text>
                ) : null}
              </View>
            </AppTooltip>
          );
          return (
            <View
              class="flex-1 justify-center overflow-hidden py-0.5"
              tooltip={headerTooltip}
            >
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
                <If when={sortInfo && (props.sorts?.length ?? 0) > 1 ? sortInfo : null}>
                  {(info) => (
                    <View class="shrink-0 flex-row items-center gap-0.5 rounded bg-primary/15 px-1">
                      <Text class="font-mono text-[10px] font-semibold text-primary">
                        {info().direction === "asc" ? "↑" : "↓"}
                        {String(info().priority)}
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
        onEditingChange={({ cell }) => {
          editingCell.set(cell ? { row: cell.row, col: cell.column } : null);
        }}
        onCellEditCommit={({ edit }) => {
          props.onDatasetMutated?.({
            rev: edit.rev,
            rowCount: edit.rowCount,
            pendingChanges: edit.pendingChanges,
          });
        }}
        onSelectionChange={({ selection: sel }) => {
          selection.set(sel);
          if (!sel || sel.row == null) {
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
          if (!props.editable && target.row != null && target.column != null) {
            props.onInspectCell?.(target.row, origColIndex(target.column));
          }
        }}
        onRowActivate={({ row }) => {
          if (!props.editable) {
            const col = selection()?.column ?? 0;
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
            rowCount: props.rowCount,
            editable: Boolean(props.editable),
            multiRows: multiRows(),
            hasBatchPaste: Boolean(props.editable && props.datasetId != null),
            onStartEdit: (r) => {
              if (ev.column != null) tableRef?.startEdit(r, ev.column);
            },
            onSetNull: (r) => {
              if (ev.column != null) tableRef?.setCellNull(r, ev.column);
            },
            onCopyCell: (r, c) => copySingleCell(r, c),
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
