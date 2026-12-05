import { cleanup, effect, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import type { DataTableSelection } from "navidog-data-table";
import {
  Badge,
  Button,
  Checkbox,
  DataGrid,
  Icon,
  IconButton,
  LoadingIndicator,
  Popover,
  type StagedRowVisuals,
} from "../../components";
import {
  formatCellDisplay,
  nativeApi,
  parseCellFromInput,
  type CellValue,
  type FilterCondition,
  type PageResult,
  type RowChange,
  type SortSpec,
} from "../../lib/native";
import { registerGlobalActionHandlers } from "../../lib/shortcuts";
import {
  clearRowDetailForTab,
  connections,
  inspectorActiveTab,
  openRowDetail,
  rowDetailTarget,
  type RowDetailTarget,
} from "../../stores/connections";
import { settings } from "../../stores/settings";
import {
  activeTabId,
  isInspectorOpen,
  openWorkspaceTab,
  statusInfo,
  updateWorkspaceTab,
  type WorkspaceTab,
} from "../../stores/workspace";
import { TableBottomBar } from "./TableBottomBar";
import { TableDialogs } from "./TableDialogs";
import { TableFilterBar } from "./TableFilterBar";

interface PendingInsertRow {
  tempId: number;
  cells: CellValue[];
}

function bytesToHexDump(bytes: number[]): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const chunk = bytes.slice(i, i + 16);
    const offset = i.toString(16).padStart(8, "0");
    const hex = chunk.map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
    const ascii = chunk
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : "."))
      .join("");
    lines.push(`${offset}  ${hex.padEnd(47, " ")}  |${ascii}|`);
  }
  return lines.join("\n");
}

function tryPrettyJson(text: string): { formatted: string; valid: boolean } {
  try {
    return { formatted: JSON.stringify(JSON.parse(text), null, 2), valid: true };
  } catch {
    return { formatted: text, valid: false };
  }
}

/**
 * Full database table viewer with pagination, multi-column sorting, hybrid raw WHERE +
 * visual filter wizard, staged transactional editing with SQL preview, and JSON/Hex value drawer.
 */
export function TableViewer(props: { tab: WorkspaceTab }) {
  const conn = () => connections().find((c) => c.id === props.tab.connectionId);
  const tableName = () => props.tab.objectName ?? props.tab.title;

  const page = signal(1);
  const pageSize = signal(settings().pageSize || 1000);
  const sorts = signal<SortSpec[]>([]);
  const rawWhere = signal("");
  const appliedRawWhere = signal("");
  const wizardOpen = signal(false);
  const filterCombinator = signal<"and" | "or">("and");
  const filterDrafts = signal<FilterCondition[]>([]);
  const appliedFilters = signal<FilterCondition[]>([]);

  const pageData = signal<PageResult | null>(null);
  const loading = signal(false);
  const errorMsg = signal<string | null>(null);

  // Staged edits
  const cellOverrides = signal<Map<string, CellValue>>(new Map());
  const deletedBaseRows = signal<Set<number>>(new Set());
  const insertedRows = signal<PendingInsertRow[]>([]);
  let nextInsertId = 1;

  // Selection & dialogs
  const gridSelection = signal<DataTableSelection | null>(null);
  const selectedRows = signal<number[]>([]);
  const hiddenColumns = signal<Set<string>>(new Set());
  const previewOpen = signal(false);
  const previewSqlLines = signal<string[]>([]);
  const applying = signal(false);

  // Side Value Drawer
  const drawerCell = signal<{ row: number; col: number } | null>(null);
  const drawerFormat = signal<"text" | "json" | "hex">("text");
  const drawerText = signal("");

  const hasPrimaryKey = () => (pageData()?.columns.some((c) => c.primaryKey) ?? false);
  const isView = () => props.tab.objectKind === "view";
  const canEdit = () => !isView() && (hasPrimaryKey() || (pageData()?.columns.length ?? 0) > 0);

  const loadPage = async () => {
    const c = conn();
    if (!c) return;
    loading.set(true);
    errorMsg.set(null);
    try {
      const res = await nativeApi.readPage(c.id, {
        database: props.tab.database ?? c.database ?? null,
        schema: props.tab.schema ?? null,
        table: tableName(),
        page: Math.max(0, page() - 1),
        pageSize: pageSize(),
        rawWhere: appliedRawWhere().trim() || null,
        filters: appliedFilters().filter((f) => f.column.trim().length > 0),
        filterCombinator: filterCombinator(),
        sorts: sorts(),
      });
      pageData.set(res);
      // Clear staged changes on fresh page reload
      cellOverrides.set(new Map());
      deletedBaseRows.set(new Set());
      insertedRows.set([]);
      statusInfo.update((prev) => ({
        ...prev,
        rowCount: res.totalRows ?? res.rows.length,
        elapsedMs: res.elapsedMs,
        pendingChanges: 0,
      }));
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      loading.set(false);
    }
  };

  // Trigger initial load and reload on page / pageSize / sorts change
  effect(() => {
    void page();
    void pageSize();
    void sorts();
    void appliedRawWhere();
    void appliedFilters();
    void loadPage();
  });

  // Compute merged rows (base rows with overrides + newly inserted rows at bottom)
  const mergedRows = (): CellValue[][] => {
    const base = pageData()?.rows ?? [];
    const overrides = cellOverrides();
    const out: CellValue[][] = base.map((row, rIdx) =>
      row.map((cell, cIdx) => overrides.get(`${rIdx}:${cIdx}`) ?? cell),
    );
    for (const ins of insertedRows()) {
      out.push(ins.cells);
    }
    return out;
  };

  const stagedVisuals = (): StagedRowVisuals => {
    const baseLen = pageData()?.rows.length ?? 0;
    const insertedSet = new Set<number>();
    insertedRows().forEach((_, i) => insertedSet.add(baseLen + i));
    const dirtySet = new Set<string>(cellOverrides().keys());
    return {
      deletedRows: deletedBaseRows(),
      insertedRows: insertedSet,
      dirtyCells: dirtySet,
    };
  };

  const buildRowChanges = (): RowChange[] => {
    const data = pageData();
    if (!data) return [];
    const cols = data.columns;
    const pkCols = cols.filter((c) => c.primaryKey);
    const keyCols = pkCols.length > 0 ? pkCols : cols;
    const changes: RowChange[] = [];
    const overrides = cellOverrides();
    const deleted = deletedBaseRows();

    const rowKeyMap = (row: CellValue[]): Record<string, CellValue> => {
      const key: Record<string, CellValue> = {};
      for (const kc of keyCols) {
        const idx = cols.findIndex((c) => c.name === kc.name);
        if (idx >= 0) key[kc.name] = row[idx];
      }
      return key;
    };

    // Deletes
    for (const rIdx of deleted) {
      const origRow = data.rows[rIdx];
      if (!origRow) continue;
      changes.push({ kind: "delete", key: rowKeyMap(origRow) });
    }

    // Updates (skip deleted rows)
    const modifiedRows = new Set<number>();
    for (const key of overrides.keys()) {
      const rIdx = Number(key.split(":")[0]);
      if (!deleted.has(rIdx)) modifiedRows.add(rIdx);
    }
    for (const rIdx of modifiedRows) {
      const origRow = data.rows[rIdx];
      if (!origRow) continue;
      const patch: Record<string, CellValue> = {};
      cols.forEach((col, cIdx) => {
        const val = overrides.get(`${rIdx}:${cIdx}`);
        if (val !== undefined) patch[col.name] = val;
      });
      if (Object.keys(patch).length > 0) {
        changes.push({ kind: "update", key: rowKeyMap(origRow), changes: patch });
      }
    }

    // Inserts
    for (const ins of insertedRows()) {
      const values: Record<string, CellValue> = {};
      cols.forEach((col, cIdx) => {
        const cell = ins.cells[cIdx];
        if (cell && cell.type !== "null") {
          values[col.name] = cell;
        }
      });
      changes.push({ kind: "insert", values });
    }
    return changes;
  };

  const pendingChangeCount = () => buildRowChanges().length;

  // Keep workspace tab dirty flag and status bar synchronized (no-op guarded)
  effect(() => {
    const count = pendingChangeCount();
    updateWorkspaceTab(props.tab.id, { dirty: count > 0 });
    if (activeTabId() === props.tab.id) {
      statusInfo.update((prev) =>
        prev.pendingChanges === count ? prev : { ...prev, pendingChanges: count },
      );
    }
  });

  const handleCellEdit = (row: number, col: number, value: CellValue) => {
    const baseLen = pageData()?.rows.length ?? 0;
    if (row >= baseLen) {
      const insIdx = row - baseLen;
      insertedRows.update((list) =>
        list.map((item, idx) => {
          if (idx !== insIdx) return item;
          const nextCells = [...item.cells];
          nextCells[col] = value;
          return { ...item, cells: nextCells };
        }),
      );
      return;
    }
    cellOverrides.update((prev) => {
      const next = new Map(prev);
      next.set(`${row}:${col}`, value);
      return next;
    });
  };

  const handleBatchPaste = (patches: Array<{ row: number; col: number; text: string | null }>) => {
    const cols = pageData()?.columns ?? [];
    for (const p of patches) {
      if (p.col < 0 || p.col >= cols.length) continue;
      const current = mergedRows()[p.row]?.[p.col];
      const nextVal: CellValue =
        p.text === null ? { type: "null" } : parseCellFromInput(p.text, current);
      // Auto-append new rows if paste extends below current rows
      while (p.row >= mergedRows().length) {
        addNewRow();
      }
      handleCellEdit(p.row, p.col, nextVal);
    }
  };

  const addNewRow = () => {
    const cols = pageData()?.columns ?? [];
    if (cols.length === 0) return;
    insertedRows.update((list) => [
      ...list,
      {
        tempId: nextInsertId++,
        cells: cols.map(() => ({ type: "null" })),
      },
    ]);
  };

  const duplicateRowAt = (rowIdx: number) => {
    const src = mergedRows()[rowIdx];
    if (!src) return;
    insertedRows.update((list) => [
      ...list,
      {
        tempId: nextInsertId++,
        cells: src.map((c) => ({ ...c })),
      },
    ]);
  };

  const deleteRowsByIndex = (indices: number[]) => {
    const baseLen = pageData()?.rows.length ?? 0;
    const baseToDelete = new Set(deletedBaseRows());
    const insToDelete = new Set<number>();
    for (const r of indices) {
      if (r < baseLen) {
        baseToDelete.add(r);
      } else {
        insToDelete.add(r - baseLen);
      }
    }
    deletedBaseRows.set(baseToDelete);
    if (insToDelete.size > 0) {
      insertedRows.update((list) => list.filter((_, idx) => !insToDelete.has(idx)));
    }
  };

  const deleteSelectedRows = () => {
    const rowsToDelete = selectedRows();
    if (rowsToDelete.length === 0) return;
    const baseLen = pageData()?.rows.length ?? 0;
    const toRemoveIns = new Set<number>();
    deletedBaseRows.update((prev) => {
      const next = new Set(prev);
      for (const r of rowsToDelete) {
        if (r < baseLen) {
          if (next.has(r)) next.delete(r);
          else next.add(r);
        } else {
          toRemoveIns.add(r - baseLen);
        }
      }
      return next;
    });
    if (toRemoveIns.size > 0) {
      insertedRows.update((list) => list.filter((_, idx) => !toRemoveIns.has(idx)));
    }
  };

  const setSelectedCellNull = () => {
    const sel = gridSelection();
    if (sel?.row != null && sel.column != null) {
      handleCellEdit(sel.row, sel.column, { type: "null" });
    }
  };

  const discardChanges = () => {
    cellOverrides.set(new Map());
    deletedBaseRows.set(new Set());
    insertedRows.set([]);
  };

  const openSqlPreview = () => {
    const c = conn();
    if (!c) return;
    const changes = buildRowChanges();
    if (changes.length === 0) return;
    try {
      const stmts = nativeApi.previewChanges(
        c.dialect,
        props.tab.schema ?? null,
        tableName(),
        changes,
      );
      previewSqlLines.set(stmts);
      previewOpen.set(true);
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  const applyStagedChanges = async () => {
    const c = conn();
    if (!c) return;
    const changes = buildRowChanges();
    if (changes.length === 0) return;
    applying.set(true);
    errorMsg.set(null);
    try {
      await nativeApi.applyChanges(
        c.id,
        tableName(),
        changes,
        props.tab.database ?? c.database ?? null,
        props.tab.schema ?? null,
      );
      previewOpen.set(false);
      await loadPage();
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      applying.set(false);
    }
  };

  // Register Cmd+S / Cmd+R when this tab is active
  effect(() => {
    if (activeTabId() !== props.tab.id) return;
    registerGlobalActionHandlers({
      onSaveOrApply: () => {
        if (pendingChangeCount() > 0) void applyStagedChanges();
      },
      onRefresh: () => void loadPage(),
    });
  });

  const openValueDrawer = (row: number, col: number) => {
    const cell = mergedRows()[row]?.[col];
    drawerCell.set({ row, col });
    if (!cell || cell.type === "null") {
      drawerFormat.set("text");
      drawerText.set("");
      return;
    }
    if (cell.type === "bytes") {
      drawerFormat.set("hex");
      drawerText.set(bytesToHexDump(cell.value));
      return;
    }
    const str = formatCellDisplay(cell);
    const trimmed = str.trim();
    if (
      cell.type === "json" ||
      ((trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")))
    ) {
      const pretty = tryPrettyJson(str);
      drawerFormat.set(pretty.valid ? "json" : "text");
      drawerText.set(pretty.formatted);
    } else {
      drawerFormat.set("text");
      drawerText.set(str);
    }
  };

  const saveDrawerValue = () => {
    const target = drawerCell();
    if (!target || !canEdit()) return;
    const existing = mergedRows()[target.row]?.[target.col];
    handleCellEdit(target.row, target.col, parseCellFromInput(drawerText(), existing));
    drawerCell.set(null);
  };

  const addFilterDraft = () => {
    const firstCol = pageData()?.columns[0]?.name ?? "";
    filterDrafts.update((list) => [...list, { column: firstCol, operator: "eq", value: "" }]);
  };

  const applyFilters = () => {
    page.set(1);
    appliedRawWhere.set(rawWhere());
    appliedFilters.set(filterDrafts().map((f) => ({ ...f })));
  };

  const clearFilters = () => {
    rawWhere.set("");
    filterDrafts.set([]);
    page.set(1);
    appliedRawWhere.set("");
    appliedFilters.set([]);
  };

  const totalRows = () => pageData()?.totalRows ?? null;
  const fromRow = () => (mergedRows().length === 0 ? 0 : (page() - 1) * pageSize() + 1);
  const toRow = () => (page() - 1) * pageSize() + (pageData()?.rows.length ?? 0);
  const hasNextPage = () => {
    const total = totalRows();
    if (total != null) return toRow() < total;
    return (pageData()?.rows.length ?? 0) >= pageSize();
  };

  const liveSqlPreview = () => {
    const scope = props.tab.schema || props.tab.database;
    const qualified = scope ? `"${scope}"."${tableName()}"` : `"${tableName()}"`;
    const where = appliedRawWhere().trim() ? ` WHERE ${appliedRawWhere().trim()}` : "";
    const offset = Math.max(0, (page() - 1) * pageSize());
    return `SELECT * FROM ${qualified}${where} LIMIT ${offset}, ${pageSize()}`;
  };

  const allColumns = () => pageData()?.columns ?? [];
  const visibleColumnCount = () => {
    const cols = allColumns();
    const hidden = hiddenColumns();
    return cols.filter((c) => !hidden.has(c.name)).length;
  };
  const toggleColumnVisibility = (colName: string, show: boolean) => {
    const next = new Set(hiddenColumns());
    if (show) {
      next.delete(colName);
    } else {
      // Keep at least one column visible.
      if (visibleColumnCount() <= 1) return;
      next.add(colName);
    }
    hiddenColumns.set(next);
  };

  /**
   * Returns the row index when the current selection spans exactly one row
   * (single cell, single-row multi-cell range, or single row selection); null otherwise.
   */
  const singleSelectedRowIndex = (): number | null => {
    const sel = gridSelection();
    const multi = selectedRows();
    const rowsLen = mergedRows().length;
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
    const cols = pageData()?.columns ?? [];
    const values = mergedRows()[rowIdx];
    if (!values || cols.length === 0) return null;
    const overrides = cellOverrides();
    const dirtyCols = new Set<number>();
    for (let c = 0; c < cols.length; c++) {
      if (overrides.has(`${rowIdx}:${c}`)) dirtyCols.add(c);
    }
    const baseRow = pageData()?.rows[rowIdx];
    const editableRow = canEdit() && !loading() && !deletedBaseRows().has(rowIdx);
    return {
      tabId: props.tab.id,
      tableName: tableName(),
      connectionName: conn()?.name ?? null,
      database: props.tab.database ?? conn()?.database ?? null,
      schema: props.tab.schema ?? null,
      rowIndex: rowIdx,
      columns: cols,
      values,
      originalValues: baseRow,
      dirtyColumns: dirtyCols,
      editable: editableRow,
      onEditCell: (colIdx, val) => handleCellEdit(rowIdx, colIdx, val),
    };
  };

  const rowDetailLinked = signal(false);

  const openCurrentRowDetails = () => {
    const rowIdx = singleSelectedRowIndex();
    if (rowIdx === null) return;
    const detail = buildRowDetail(rowIdx);
    if (detail) {
      rowDetailLinked.set(true);
      openRowDetail(detail);
    }
  };

  const isRowDetailActive = () =>
    isInspectorOpen() &&
    inspectorActiveTab() === "row" &&
    rowDetailTarget()?.tabId === props.tab.id;

  // Keep the Inspector Row Details tab live-synced while this tab owns it.
  effect(() => {
    if (!rowDetailLinked()) return;
    const rowIdx = singleSelectedRowIndex();
    if (rowIdx === null) {
      rowDetailLinked.set(false);
      clearRowDetailForTab(props.tab.id);
      return;
    }
    const next = buildRowDetail(rowIdx);
    if (next) rowDetailTarget.set(next);
  });

  cleanup(() => {
    rowDetailLinked.set(false);
    clearRowDetailForTab(props.tab.id);
  });

  return (
    <View class="flex-1 bg-background" testID="table-viewer">
      {/* Compact top bar: table identity, row details, columns picker, filter toggle, design table */}
      <View class="flex-row items-center justify-between gap-2 border-b border-hairline bg-surface-subtle px-3 py-1.5">
        <View class="flex-row items-center gap-1.5">
          <Icon name={isView() ? "eye" : "table"} size={14} tone="primary" />
          <Text class="text-xs font-semibold text-foreground">{tableName()}</Text>
          <If when={props.tab.schema}>
            {(s) => <Badge label={s()} tone="neutral" />}
          </If>
          <If when={applying()}>
            <LoadingIndicator label={t("app.saving")} class="ml-1" />
          </If>
        </View>

        <View class="flex-row items-center gap-1.5">
          <If when={singleSelectedRowIndex() !== null}>
            <Button
              size="xs"
              variant={isRowDetailActive() ? "secondary" : "ghost"}
              icon="file-text"
              label={t("grid.row_details")}
              onPress={openCurrentRowDetails}
            />
          </If>
          <If when={allColumns().length > 0}>
            <Popover
              align="end"
              class="w-60 p-2"
              trigger={
                <Button
                  size="xs"
                  variant={hiddenColumns().size > 0 ? "secondary" : "ghost"}
                  icon="columns"
                  label={
                    hiddenColumns().size > 0
                      ? `${t("grid.columns_picker")} (${visibleColumnCount()}/${allColumns().length})`
                      : t("grid.columns_picker")
                  }
                  onPress={() => {}}
                />
              }
            >
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between border-b border-hairline pb-1.5">
                  <Text class="text-xs font-semibold text-foreground">
                    {t("grid.columns_picker")}
                  </Text>
                  <Button
                    size="xs"
                    variant="ghost"
                    label={t("grid.show_all_columns")}
                    disabled={hiddenColumns().size === 0}
                    onPress={() => hiddenColumns.set(new Set())}
                  />
                </View>
                <Scroll class="max-h-64">
                  <View class="gap-1 py-0.5">
                    <Each of={allColumns()} key={(c) => c.name}>
                      {(col) => {
                        const visible = () => !hiddenColumns().has(col().name);
                        return (
                          <View class="flex-row items-center justify-between gap-2 rounded px-1 py-0.5 hover:bg-accent/50">
                            <Checkbox
                              checked={visible()}
                              disabled={visible() && visibleColumnCount() <= 1}
                              label={col().name}
                              onChange={(checked) => toggleColumnVisibility(col().name, checked)}
                              class="min-w-0 flex-1"
                            />
                            <Text class="shrink-0 font-mono text-[10px] text-muted-foreground">
                              {col().dataType}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </Scroll>
              </View>
            </Popover>
          </If>
          <Button
            size="xs"
            variant={wizardOpen() ? "secondary" : "ghost"}
            icon="filter"
            label={t("grid.filter_wizard")}
            onPress={() => {
              wizardOpen.update((v) => !v);
              if (wizardOpen() && filterDrafts().length === 0) addFilterDraft();
            }}
          />
          <If when={!isView()}>
            <Button
              size="xs"
              variant="outline"
              icon="wrench"
              label={t("navigator.action_design_table")}
              onPress={() =>
                openWorkspaceTab({
                  id: `designer:${props.tab.connectionId}:${props.tab.database ?? ""}:${props.tab.schema ?? ""}:${tableName()}`,
                  kind: "table-designer",
                  title: t("designer.table_title_edit", { name: tableName() }),
                  connectionId: props.tab.connectionId,
                  database: props.tab.database,
                  schema: props.tab.schema,
                  objectName: tableName(),
                  objectKind: "table",
                })
              }
            />
          </If>
        </View>
      </View>

      <TableFilterBar
        rawWhere={rawWhere()}
        onRawWhereChange={(v) => rawWhere.set(v)}
        hasActiveFilter={Boolean(appliedRawWhere() || appliedFilters().length > 0 || rawWhere())}
        wizardOpen={wizardOpen()}
        combinator={filterCombinator()}
        onCombinatorChange={(v) => filterCombinator.set(v)}
        drafts={filterDrafts()}
        columns={pageData()?.columns ?? []}
        onAddDraft={addFilterDraft}
        onUpdateDraft={(idx, patch) =>
          filterDrafts.update((list) => list.map((it, i) => (i === idx ? { ...it, ...patch } : it)))
        }
        onRemoveDraft={(idx) => filterDrafts.update((list) => list.filter((_, i) => i !== idx))}
        onApply={applyFilters}
        onClear={clearFilters}
      />

      {/* Warnings / Errors */}
      <If when={!isView() && pageData() && !hasPrimaryKey()}>
        <View class="flex-row items-center gap-1.5 border-b border-warning/30 bg-warning/10 px-3 py-1">
          <Icon name="alert-triangle" size={12} tone="warning" />
          <Text class="text-[11px] text-warning">{t("grid.no_primary_key_warning")}</Text>
        </View>
      </If>
      <If when={errorMsg()}>
        {(err) => (
          <View class="flex-row items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5">
            <Text class="flex-1 font-mono text-[11px] text-destructive">{err()}</Text>
            <IconButton icon="x" size="xs" accessibilityLabel={t("common.close")} onPress={() => errorMsg.set(null)} />
          </View>
        )}
      </If>

      {/* Main custom Rust DataGrid (GPUI-aligned: keep rows visible while bottom RefreshButton spins and lock edits) */}
      <DataGrid
        columns={pageData()?.columns ?? []}
        rows={mergedRows()}
        dialect={conn()?.dialect}
        tableName={tableName()}
        sorts={sorts()}
        onSortsChange={(next) => {
          page.set(1);
          sorts.set(next);
        }}
        hiddenColumns={hiddenColumns()}
        onHiddenColumnsChange={(next) => hiddenColumns.set(next)}
        editable={canEdit() && !loading()}
        stagedVisuals={stagedVisuals()}
        loading={false}
        onCellEdit={handleCellEdit}
        onBatchPaste={handleBatchPaste}
        onSelectionChange={(sel, multi) => {
          gridSelection.set(sel);
          selectedRows.set(multi);
        }}
        onInspectCell={openValueDrawer}
        onInsertRow={canEdit() ? addNewRow : undefined}
        onDuplicateRow={canEdit() ? duplicateRowAt : undefined}
        onDeleteRows={canEdit() ? deleteRowsByIndex : undefined}
      />

      <TableBottomBar
        isView={isView()}
        selectedRowCount={selectedRows().length}
        pendingChangeCount={pendingChangeCount()}
        loading={loading()}
        applying={applying()}
        liveSqlPreview={liveSqlPreview()}
        page={page()}
        pageSize={pageSize()}
        fromRow={fromRow()}
        toRow={toRow()}
        totalRows={totalRows()}
        hasNextPage={hasNextPage()}
        elapsedMs={pageData()?.elapsedMs ?? null}
        onAddRow={addNewRow}
        onDeleteSelected={deleteSelectedRows}
        onApplyChanges={() => void applyStagedChanges()}
        onDiscardChanges={discardChanges}
        onPreviewSql={openSqlPreview}
        onRefresh={() => void loadPage()}
        onPrevPage={() => page.update((p) => Math.max(1, p - 1))}
        onNextPage={() => page.update((p) => p + 1)}
        onPageSizeChange={(size) => {
          page.set(1);
          pageSize.set(size);
        }}
      />

      <TableDialogs
        previewOpen={previewOpen()}
        onClosePreview={() => previewOpen.set(false)}
        previewSqlLines={previewSqlLines()}
        applying={applying()}
        onApplyStaged={() => void applyStagedChanges()}
        drawerOpen={drawerCell() !== null}
        onCloseDrawer={() => drawerCell.set(null)}
        drawerTitle={
          drawerCell()
            ? `${t("grid.value_drawer_title")}: ${
                pageData()?.columns[drawerCell()!.col]?.name ?? ""
              } (Row ${drawerCell()!.row + 1})`
            : t("grid.value_drawer_title")
        }
        drawerFormat={drawerFormat()}
        onChangeDrawerFormat={(nextFmt) => {
          const target = drawerCell();
          drawerFormat.set(nextFmt);
          if (!target) return;
          const cell = mergedRows()[target.row]?.[target.col];
          if (nextFmt === "json") {
            drawerText.set(tryPrettyJson(drawerText()).formatted);
          } else if (nextFmt === "hex") {
            if (cell?.type === "bytes") {
              drawerText.set(bytesToHexDump(cell.value));
            } else {
              const bytes = Array.from(drawerText()).map((ch) => ch.charCodeAt(0) & 0xff);
              drawerText.set(bytesToHexDump(bytes));
            }
          }
        }}
        drawerText={drawerText()}
        onChangeDrawerText={(v) => drawerText.set(v)}
        canEdit={canEdit()}
        onSetDrawerNull={() => {
          const target = drawerCell();
          if (target) handleCellEdit(target.row, target.col, { type: "null" });
          drawerCell.set(null);
        }}
        onSaveDrawer={saveDrawerValue}
      />
    </View>
  );
}
