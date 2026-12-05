import { effect, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import type { DataTableSelection } from "navidog-data-table";
import {
  Badge,
  Button,
  CodeEditor,
  DataGrid,
  DrawerSheet,
  Icon,
  IconButton,
  LoadingIndicator,
  ModalDialog,
  Select,
  Separator,
  Tabs,
  TextInput,
  type StagedRowVisuals,
} from "../../components";
import {
  formatCellDisplay,
  nativeApi,
  parseCellFromInput,
  type CellValue,
  type FilterCondition,
  type FilterOperator,
  type PageResult,
  type RowChange,
  type SortSpec,
} from "../../lib/native";
import { registerGlobalActionHandlers } from "../../lib/shortcuts";
import { connections } from "../../stores/connections";
import { settings } from "../../stores/settings";
import {
  activeTabId,
  openWorkspaceTab,
  statusInfo,
  updateWorkspaceTab,
  type WorkspaceTab,
} from "../../stores/workspace";

interface PendingInsertRow {
  tempId: number;
  cells: CellValue[];
}

const FILTER_OPERATORS: Array<{ value: FilterOperator; label: string }> = [
  { value: "eq", label: "=" },
  { value: "neq", label: "!=" },
  { value: "gt", label: ">" },
  { value: "gte", label: ">=" },
  { value: "lt", label: "<" },
  { value: "lte", label: "<=" },
  { value: "contains", label: "CONTAINS" },
  { value: "startsWith", label: "STARTS WITH" },
  { value: "endsWith", label: "ENDS WITH" },
  { value: "isNull", label: "IS NULL" },
  { value: "isNotNull", label: "IS NOT NULL" },
  { value: "in", label: "IN (...)" },
];

const PAGE_SIZE_OPTIONS = [
  { value: "100", label: "100" },
  { value: "500", label: "500" },
  { value: "1000", label: "1000" },
  { value: "5000", label: "5000" },
];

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

  return (
    <View class="flex-1 bg-background" testID="table-viewer">
      {/* Compact top bar: table identity, filter toggle, design table, loading state */}
      <View class="flex-row items-center justify-between gap-2 border-b border-hairline bg-surface-subtle px-3 py-1.5">
        <View class="flex-row items-center gap-1.5">
          <Icon name={isView() ? "eye" : "table"} size={14} tone="primary" />
          <Text class="text-xs font-semibold text-foreground">{tableName()}</Text>
          <If when={props.tab.schema}>
            {(s) => <Badge label={s()} tone="neutral" />}
          </If>
          <If when={loading()}>
            <LoadingIndicator label={t("app.loading")} class="ml-1" />
          </If>
          <If when={applying()}>
            <LoadingIndicator label={t("app.saving")} class="ml-1" />
          </If>
        </View>

        <View class="flex-row items-center gap-1.5">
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

      {/* Hybrid filter bar: quick raw WHERE + expandable visual wizard */}
      <View class="border-b border-border bg-surface-subtle/60 px-3 py-1.5">
        <View class="flex-row items-center gap-2">
          <Text class="font-mono text-[11px] font-semibold text-muted-foreground">WHERE</Text>
          <TextInput
            value={rawWhere()}
            onChange={(v) => rawWhere.set(v)}
            onSubmit={applyFilters}
            placeholder={t("grid.where_placeholder")}
            monospace
            class="flex-1"
          />
          <Button size="xs" variant="primary" label={t("grid.apply_filter")} onPress={applyFilters} />
          <If when={appliedRawWhere() || appliedFilters().length > 0 || rawWhere()}>
            <Button size="xs" variant="ghost" label={t("grid.clear_filter")} onPress={clearFilters} />
          </If>
        </View>

        <If when={wizardOpen()}>
          <View class="mt-2 gap-1.5 rounded-md border border-border bg-background p-2">
            <View class="flex-row items-center justify-between">
              <View class="flex-row items-center gap-2">
                <Text class="text-[11px] font-medium text-muted-foreground">
                  {t("grid.filter_wizard")}
                </Text>
                <Select
                  value={filterCombinator()}
                  options={[
                    { value: "and", label: "Match ALL (AND)" },
                    { value: "or", label: "Match ANY (OR)" },
                  ]}
                  onChange={(v) => filterCombinator.set(v as "and" | "or")}
                  accessibilityLabel="Filter combinator"
                />
              </View>
              <Button size="xs" variant="outline" icon="plus" label={t("grid.add_condition")} onPress={addFilterDraft} />
            </View>

            <Each of={filterDrafts()} key={(_, idx) => String(idx)}>
              {(cond, idx) => (
                <View class="flex-row items-center gap-1.5">
                  <Select
                    value={cond().column}
                    options={(pageData()?.columns ?? []).map((c) => ({
                      value: c.name,
                      label: c.name,
                    }))}
                    onChange={(col) =>
                      filterDrafts.update((list) =>
                        list.map((it, i) => (i === idx() ? { ...it, column: col ?? "" } : it)),
                      )
                    }
                    accessibilityLabel="Filter column"
                  />
                  <Select
                    value={cond().operator}
                    options={FILTER_OPERATORS}
                    onChange={(op) =>
                      filterDrafts.update((list) =>
                        list.map((it, i) =>
                          i === idx() ? { ...it, operator: op as FilterOperator } : it,
                        ),
                      )
                    }
                    accessibilityLabel="Filter operator"
                  />
                  <If when={cond().operator !== "isNull" && cond().operator !== "isNotNull"}>
                    <TextInput
                      value={cond().value ?? ""}
                      onChange={(val) =>
                        filterDrafts.update((list) =>
                          list.map((it, i) => (i === idx() ? { ...it, value: val } : it)),
                        )
                      }
                      onSubmit={applyFilters}
                      placeholder={t("common.value")}
                      monospace
                      class="flex-1"
                    />
                  </If>
                  <IconButton
                    icon="x"
                    size="xs"
                    accessibilityLabel={t("common.remove")}
                    onPress={() =>
                      filterDrafts.update((list) => list.filter((_, i) => i !== idx()))
                    }
                  />
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>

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

      {/* Main custom Rust DataGrid */}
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
        editable={canEdit()}
        stagedVisuals={stagedVisuals()}
        loading={loading()}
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

      {/* Navicat-style Bottom Action + Live SQL + Pagination Footer */}
      <View class="flex-row items-center justify-between gap-2 border-t border-hairline bg-surface-subtle px-2.5 py-1">
        {/* Left: Row actions (+, -, apply ✓, discard ✕, preview SQL, reload ↻) */}
        <View class="flex-row items-center gap-0.5">
          <If when={!isView()}>
            <IconButton
              icon="plus"
              size="xs"
              accessibilityLabel={t("grid.add_row")}
              tooltip={t("grid.add_row")}
              onPress={addNewRow}
            />
            <IconButton
              icon="trash"
              size="xs"
              disabled={selectedRows().length === 0}
              accessibilityLabel={t("grid.delete_rows")}
              tooltip={t("grid.delete_rows")}
              onPress={deleteSelectedRows}
            />
            <Separator vertical class="mx-1 h-3.5" />
            <IconButton
              icon="check"
              size="xs"
              disabled={pendingChangeCount() === 0 || applying()}
              accessibilityLabel={t("grid.apply_changes")}
              tooltip={t("grid.apply_changes")}
              onPress={() => void applyStagedChanges()}
            />
            <IconButton
              icon="x"
              size="xs"
              disabled={pendingChangeCount() === 0 || applying()}
              accessibilityLabel={t("grid.discard_changes")}
              tooltip={t("grid.discard_changes")}
              onPress={discardChanges}
            />
            <If when={pendingChangeCount() > 0}>
              <Button
                size="xs"
                variant="ghost"
                label={`${t("common.preview_sql")} (${pendingChangeCount()})`}
                onPress={openSqlPreview}
              />
            </If>
            <Separator vertical class="mx-1 h-3.5" />
          </If>
          <IconButton
            icon="refresh"
            size="xs"
            disabled={loading()}
            accessibilityLabel={t("common.refresh")}
            tooltip={t("common.refresh")}
            onPress={() => void loadPage()}
          />
        </View>

        {/* Center: Live SQL preview (Navicat style) */}
        <Text class="min-w-0 flex-1 truncate px-2 text-center font-mono text-[10.5px] text-muted-foreground">
          {liveSqlPreview()}
        </Text>

        {/* Right: Pagination + page size + elapsed time */}
        <View class="flex-row items-center gap-1.5">
          <IconButton
            icon="chevron-left"
            size="xs"
            disabled={page() <= 1 || loading()}
            accessibilityLabel={t("grid.prev_page")}
            onPress={() => page.update((p) => Math.max(1, p - 1))}
          />
          <Text class="font-mono text-[11px] text-muted-foreground">
            {totalRows() != null
              ? t("grid.page_info", {
                  page: page(),
                  from: fromRow(),
                  to: toRow(),
                  total: totalRows()!,
                })
              : t("grid.page_info_unknown", {
                  page: page(),
                  from: fromRow(),
                  to: toRow(),
                })}
          </Text>
          <IconButton
            icon="chevron-right"
            size="xs"
            disabled={!hasNextPage() || loading()}
            accessibilityLabel={t("grid.next_page")}
            onPress={() => page.update((p) => p + 1)}
          />
          <Select
            value={String(pageSize())}
            options={PAGE_SIZE_OPTIONS}
            onChange={(v) => {
              page.set(1);
              pageSize.set(Number(v) || 1000);
            }}
            accessibilityLabel="Page size"
          />
          <If when={pageData()?.elapsedMs != null}>
            <Text class="font-mono text-[10.5px] text-muted-foreground">
              {t("shell.status_elapsed", { ms: pageData()!.elapsedMs })}
            </Text>
          </If>
        </View>
      </View>

      {/* Preview SQL Modal */}
      <ModalDialog
        open={previewOpen()}
        onClose={() => previewOpen.set(false)}
        title={t("grid.preview_changes_title")}
        size="lg"
        footer={
          <View class="flex-row items-center justify-end gap-2">
            <Button variant="ghost" label={t("common.cancel")} onPress={() => previewOpen.set(false)} />
            <Button
              variant="primary"
              busy={applying()}
              label={t("grid.apply_changes")}
              onPress={() => void applyStagedChanges()}
            />
          </View>
        }
      >
        <View class="h-72 overflow-hidden rounded-md border border-border">
          <CodeEditor
            value={previewSqlLines().join(";\n\n") + (previewSqlLines().length > 0 ? ";" : "")}
            language="sql"
            readOnly
          />
        </View>
      </ModalDialog>

      {/* Cell Value Drawer (Text / JSON / Hex) */}
      <DrawerSheet
        open={drawerCell() !== null}
        onClose={() => drawerCell.set(null)}
        title={
          drawerCell()
            ? `${t("grid.value_drawer_title")}: ${
                pageData()?.columns[drawerCell()!.col]?.name ?? ""
              } (Row ${drawerCell()!.row + 1})`
            : t("grid.value_drawer_title")
        }
      >
        <View class="flex-1 gap-3">
          <Tabs
            value={drawerFormat()}
            items={[
              { id: "text", label: t("grid.value_format_text") },
              { id: "json", label: t("grid.value_format_json") },
              { id: "hex", label: t("grid.value_format_hex") },
            ]}
            onChange={(fmt) => {
              const target = drawerCell();
              const nextFmt = fmt as "text" | "json" | "hex";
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
          />

          <View class="flex-1 overflow-hidden rounded-md border border-border">
            <If when={drawerFormat() === "hex"}>
              <Scroll class="flex-1 bg-surface-subtle p-3">
                <Text class="font-mono text-xs leading-5 text-foreground">{drawerText()}</Text>
              </Scroll>
            </If>
            <If when={drawerFormat() !== "hex"}>
              <CodeEditor
                value={drawerText()}
                language={drawerFormat() === "json" ? "json" : "plain"}
                readOnly={!canEdit()}
                onChange={({ value }) => drawerText.set(value)}
              />
            </If>
          </View>

          <If when={canEdit() && drawerFormat() !== "hex"}>
            <View class="flex-row items-center justify-between">
              <Button
                size="sm"
                variant="ghost"
                label={t("grid.set_null")}
                onPress={() => {
                  const target = drawerCell();
                  if (target) handleCellEdit(target.row, target.col, { type: "null" });
                  drawerCell.set(null);
                }}
              />
              <View class="flex-row items-center gap-2">
                <Button size="sm" variant="ghost" label={t("common.cancel")} onPress={() => drawerCell.set(null)} />
                <Button size="sm" variant="primary" label={t("common.apply")} onPress={saveDrawerValue} />
              </View>
            </View>
          </If>
        </View>
      </DrawerSheet>
    </View>
  );
}
