import { cleanup, effect, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  AppTooltip,
  Badge,
  Button,
  Checkbox,
  DataGrid,
  ErrorBanner,
  Icon,
  LoadingIndicator,
  Popover,
  type DatasetMutationSummary,
} from "../../components";
import {
  nativeApi,
  type FilterCondition,
  type PageResult,
  type SortSpec,
} from "../../lib/native";
import { registerGlobalActionHandlers } from "../../lib/shortcuts";
import { connectedStatus, connections } from "../../stores/connections";
import { settings } from "../../stores/settings";
import {
  activeTabId,
  isWorkspaceTabVisible,
  openWorkspaceTab,
  statusInfo,
  updateWorkspaceTab,
  type WorkspaceTab,
} from "../../stores/workspace";
import { TableBottomBar } from "./TableBottomBar";
import { TableDialogs } from "./TableDialogs";
import { TableFilterBar } from "./TableFilterBar";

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
 * Bounded LRU registry of mounted TableViewer native datasets.
 * Caps resident clean background datasets to `MAX_LIVE_TABLE_DATASETS` so opening many
 * table tabs does not accumulate gigabytes in Rust memory. Tabs with pending edits are
 * never evicted; evicted clean tabs seamlessly reload their exact page/sorts/filters on focus.
 */
const MAX_LIVE_TABLE_DATASETS = 4;
interface LiveTableEntry {
  tabId: string;
  canEvict: () => boolean;
  evict: () => void;
}
const liveTableDatasets = new Map<string, LiveTableEntry>();

function touchLiveTableDataset(entry: LiveTableEntry): void {
  liveTableDatasets.delete(entry.tabId);
  liveTableDatasets.set(entry.tabId, entry);
  if (liveTableDatasets.size <= MAX_LIVE_TABLE_DATASETS) return;
  for (const [id, candidate] of liveTableDatasets) {
    if (liveTableDatasets.size <= MAX_LIVE_TABLE_DATASETS) break;
    if (id === entry.tabId) continue;
    if (candidate.canEvict()) {
      liveTableDatasets.delete(id);
      candidate.evict();
    }
  }
}

function unregisterLiveTableDataset(tabId: string): void {
  liveTableDatasets.delete(tabId);
}

/**
 * Full database table viewer backed by an in-process Rust `GridDataset` with pagination,
 * multi-column sorting, hybrid raw WHERE + visual filter wizard, staged transactional
 * editing with SQL preview, and on-demand JSON/Hex value drawer.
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
  const datasetRev = signal(0);
  const currentRowCount = signal(0);
  const pendingChangeCount = signal(0);
  const loading = signal(false);
  const errorMsg = signal<string | null>(null);

  // Track latest dataset ID and closure state in plain variables so reload/unmount
  // always disposes prior or late-arriving native memory.
  let activeDatasetId: number | null = null;
  let loadedDatabase: string | null = null;
  let lastPageMeta: PageResult | null = null;
  let loadSeq = 0;
  let closed = false;
  let needsLoad = true;
  let lastQuerySig = "";

  const updateActiveStatus = (rowCount: number, elapsedMs: number, pending: number) => {
    if (activeTabId() !== props.tab.id) return;
    statusInfo.update((prev) =>
      prev.rowCount === rowCount &&
      prev.elapsedMs === elapsedMs &&
      prev.pendingChanges === pending
        ? prev
        : { ...prev, rowCount, elapsedMs, pendingChanges: pending },
    );
  };

  const disposeActiveDataset = () => {
    unregisterLiveTableDataset(props.tab.id);
    if (activeDatasetId !== null) {
      nativeApi.disposeDataset(activeDatasetId);
      activeDatasetId = null;
      loadedDatabase = null;
    }
  };

  const evictBackgroundDataset = () => {
    if (closed || activeDatasetId === null) return;
    loadSeq++;
    const prevId = activeDatasetId;
    activeDatasetId = null;
    loadedDatabase = null;
    lastPageMeta = null;
    needsLoad = true;
    pageData.set(null);
    currentRowCount.set(0);
    datasetRev.update((v) => v + 1);
    nativeApi.disposeDataset(prevId);
  };

  cleanup(() => {
    closed = true;
    loadSeq++;
    disposeActiveDataset();
  });

  // Selection & dialogs
  const selectedRows = signal<number[]>([]);
  const hiddenColumns = signal<Set<string>>(new Set());
  const previewOpen = signal(false);
  const previewSqlLines = signal<string[]>([]);
  const applying = signal(false);

  // Side Value Drawer (reads 1 cell on demand from Rust)
  const drawerCell = signal<{ row: number; col: number } | null>(null);
  const drawerFormat = signal<"text" | "json" | "hex">("text");
  const drawerText = signal("");

  const hasPrimaryKey = () => pageData()?.columns.some((c) => c.primaryKey) ?? false;
  const isView = () => props.tab.objectKind === "view";
  const canEdit = () => !isView() && (hasPrimaryKey() || (pageData()?.columns.length ?? 0) > 0);

  const isConnected = () => {
    const c = conn();
    return Boolean(c && connectedStatus()[c.id]);
  };

  const applyMutationStats = (stats: DatasetMutationSummary) => {
    datasetRev.set(stats.rev);
    currentRowCount.set(stats.rowCount);
    pendingChangeCount.set(stats.pendingChanges);
  };

  const loadPage = async () => {
    const c = conn();
    if (closed || !c || !connectedStatus()[c.id]) return;
    const reqSeq = ++loadSeq;
    loading.set(true);
    errorMsg.set(null);
    try {
      const targetDb = props.tab.database ?? c.database ?? null;
      const res = await nativeApi.readPage(c.id, {
        database: targetDb,
        schema: props.tab.schema ?? null,
        table: tableName(),
        page: Math.max(0, page() - 1),
        pageSize: pageSize(),
        rawWhere: appliedRawWhere().trim() || null,
        filters: appliedFilters().filter((f) => f.column.trim().length > 0),
        filterCombinator: filterCombinator(),
        sorts: sorts(),
      });
      if (closed || reqSeq !== loadSeq) {
        nativeApi.disposeDataset(res.datasetId);
        return;
      }
      const prevId = activeDatasetId;
      activeDatasetId = res.datasetId;
      loadedDatabase = targetDb;
      lastPageMeta = res;
      needsLoad = false;
      pageData.set(res);
      datasetRev.set(1);
      currentRowCount.set(res.rowCount);
      pendingChangeCount.set(0);
      if (prevId !== null && prevId !== res.datasetId) {
        nativeApi.disposeDataset(prevId);
      }
      touchLiveTableDataset({
        tabId: props.tab.id,
        canEvict: () =>
          !isWorkspaceTabVisible(props.tab.id) &&
          pendingChangeCount() === 0 &&
          !loading(),
        evict: evictBackgroundDataset,
      });
      updateActiveStatus(res.totalRows ?? res.rowCount, res.elapsedMs, 0);
    } catch (err) {
      if (reqSeq === loadSeq) {
        errorMsg.set(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (reqSeq === loadSeq) loading.set(false);
    }
  };

  // Trigger initial load and reload only while this tab is visible; hidden background tabs
  // mark themselves stale on reconnect/param changes and load immediately upon becoming visible.
  effect(() => {
    const connected = isConnected();
    const visible = isWorkspaceTabVisible(props.tab.id);
    const resolvedDb = props.tab.database ?? conn()?.database ?? null;
    const p = page();
    const ps = pageSize();
    const s = sorts();
    const rw = appliedRawWhere();
    const af = appliedFilters();
    const fc = filterCombinator();
    if (!connected) {
      loadSeq++;
      loading.set(false);
      needsLoad = true;
      return;
    }
    const sig = `${resolvedDb ?? ""}:${p}:${ps}:${rw}:${fc}:${JSON.stringify(s)}:${JSON.stringify(af)}`;
    const dbDivergedWithPending =
      activeDatasetId !== null && pendingChangeCount() > 0 && loadedDatabase !== resolvedDb;
    if (sig !== lastQuerySig) {
      lastQuerySig = sig;
      needsLoad = true;
      // Invalidate any in-flight request for the previous signature so a late response
      // cannot overwrite a hidden or pending-edit tab with stale rows or clear `needsLoad`.
      if (!visible || dbDivergedWithPending) {
        loadSeq++;
        loading.set(false);
      }
    }
    if (!visible) return;
    if (dbDivergedWithPending) return;
    if (needsLoad || activeDatasetId === null) {
      void loadPage();
    } else if (lastPageMeta) {
      // Tab switched back with a warm dataset: refresh LRU order and status bar.
      touchLiveTableDataset({
        tabId: props.tab.id,
        canEvict: () =>
          !isWorkspaceTabVisible(props.tab.id) &&
          pendingChangeCount() === 0 &&
          !loading(),
        evict: evictBackgroundDataset,
      });
      updateActiveStatus(
        lastPageMeta.totalRows ?? lastPageMeta.rowCount,
        lastPageMeta.elapsedMs,
        pendingChangeCount(),
      );
    }
  });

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

  const addNewRow = () => {
    const dsId = pageData()?.datasetId;
    if (dsId == null) return;
    applyMutationStats(nativeApi.addDatasetRow(dsId));
  };

  const duplicateRowAt = (rowIdx: number) => {
    const dsId = pageData()?.datasetId;
    if (dsId == null) return;
    applyMutationStats(nativeApi.duplicateDatasetRow(dsId, rowIdx));
  };

  const deleteRowsByIndex = (indices: number[]) => {
    const dsId = pageData()?.datasetId;
    if (dsId == null || indices.length === 0) return;
    applyMutationStats(nativeApi.deleteDatasetRows(dsId, indices, false));
  };

  const deleteSelectedRows = () => {
    const dsId = pageData()?.datasetId;
    const rowsToDelete = selectedRows();
    if (dsId == null || rowsToDelete.length === 0) return;
    applyMutationStats(nativeApi.deleteDatasetRows(dsId, rowsToDelete, true));
  };

  const discardChanges = () => {
    const dsId = pageData()?.datasetId;
    if (dsId == null) return;
    applyMutationStats(nativeApi.discardDatasetChanges(dsId));
  };

  const openSqlPreview = () => {
    const c = conn();
    const dsId = pageData()?.datasetId;
    if (!c || dsId == null || pendingChangeCount() === 0) return;
    try {
      const stmts = nativeApi.previewDatasetChanges(
        dsId,
        c.dialect,
        props.tab.schema ?? null,
        tableName(),
      );
      if (stmts.length === 0) return;
      previewSqlLines.set(stmts);
      previewOpen.set(true);
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  const applyStagedChanges = async () => {
    const c = conn();
    const dsId = pageData()?.datasetId;
    if (!c || dsId == null || pendingChangeCount() === 0) return;
    const currentDb = props.tab.database ?? c.database ?? null;
    if (loadedDatabase !== currentDb) {
      errorMsg.set(
        `Connection default database changed (${loadedDatabase ?? "default"} -> ${currentDb ?? "default"}); discard or reconcile pending changes before applying.`,
      );
      return;
    }
    applying.set(true);
    errorMsg.set(null);
    try {
      await nativeApi.applyDatasetChanges(
        c.id,
        dsId,
        tableName(),
        loadedDatabase,
        props.tab.schema ?? null,
      );
      if (closed) return;
      // Sync cleared pending state immediately so a refresh failure cannot replay committed changes.
      if (activeDatasetId === dsId) {
        applyMutationStats(nativeApi.datasetStats(dsId));
      }
      previewOpen.set(false);
      await loadPage();
    } catch (err) {
      if (!closed) {
        errorMsg.set(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (!closed) applying.set(false);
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
    const dsId = pageData()?.datasetId;
    if (dsId == null) return;
    const detail = nativeApi.getDatasetCellDetail(dsId, row, col);
    drawerCell.set({ row, col });
    if (!detail || detail.kind === "null") {
      drawerFormat.set("text");
      drawerText.set("");
      return;
    }
    if (detail.kind === "bytes") {
      drawerFormat.set("hex");
      drawerText.set(bytesToHexDump(detail.bytes ?? []));
      return;
    }
    const str = detail.text;
    const trimmed = str.trim();
    if (
      detail.kind === "json" ||
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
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
    const dsId = pageData()?.datasetId;
    if (!target || dsId == null || !canEdit()) return;
    // Submit lossless text directly to Rust so exact 64-bit integers and decimals are never rounded.
    const stats = nativeApi.setDatasetCellInput(dsId, target.row, target.col, drawerText());
    applyMutationStats(stats);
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
  const fromRow = () => (currentRowCount() === 0 ? 0 : (page() - 1) * pageSize() + 1);
  const toRow = () => (page() - 1) * pageSize() + (pageData()?.rowCount ?? 0);
  const hasNextPage = () => {
    const total = totalRows();
    if (total != null) return toRow() < total;
    return (pageData()?.rowCount ?? 0) >= pageSize();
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

  return (
    <View class="flex-1 bg-background" testID="table-viewer">
      {/* Compact top bar: table identity, columns picker, filter toggle, design table, loading state */}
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
                          <View
                            class="flex-row items-center justify-between gap-2 rounded px-1 py-0.5 hover:bg-accent/50"
                            tooltip={
                              <AppTooltip
                                text={
                                  col().dataType
                                    ? `${col().name} — ${col().dataType}`
                                    : col().name
                                }
                                mono
                              />
                            }
                          >
                            <Checkbox
                              checked={visible()}
                              disabled={visible() && visibleColumnCount() <= 1}
                              label={col().name}
                              onChange={(checked) => toggleColumnVisibility(col().name, checked)}
                              class="min-w-0 flex-1"
                            />
                            <Text class="max-w-28 shrink-0 truncate font-mono text-[10px] text-muted-foreground">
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
          <ErrorBanner message={err()} mono onDismiss={() => errorMsg.set(null)} />
        )}
      </If>

      {/* Pure-Rust DataGrid backed directly by the in-process Rust GridDataset */}
      <DataGrid
        datasetId={pageData()?.datasetId ?? null}
        datasetRev={datasetRev()}
        rowCount={currentRowCount()}
        columns={pageData()?.columns ?? []}
        dialect={conn()?.dialect}
        tableName={tableName()}
        connectionName={conn()?.name ?? null}
        database={props.tab.database ?? conn()?.database ?? null}
        schema={props.tab.schema ?? null}
        sorts={sorts()}
        onSortsChange={(next) => {
          page.set(1);
          sorts.set(next);
        }}
        hiddenColumns={hiddenColumns()}
        onHiddenColumnsChange={(next) => hiddenColumns.set(next)}
        editable={canEdit() && !loading()}
        loading={false}
        onDatasetMutated={applyMutationStats}
        onSelectionChange={(_, multi) => {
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
          const dsId = pageData()?.datasetId;
          drawerFormat.set(nextFmt);
          if (!target || dsId == null) return;
          const detail = nativeApi.getDatasetCellDetail(dsId, target.row, target.col);
          if (nextFmt === "json") {
            drawerText.set(tryPrettyJson(drawerText()).formatted);
          } else if (nextFmt === "hex") {
            if (detail?.kind === "bytes") {
              drawerText.set(bytesToHexDump(detail.bytes ?? []));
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
          const dsId = pageData()?.datasetId;
          if (target && dsId != null) {
            applyMutationStats(
              nativeApi.setDatasetCell(dsId, target.row, target.col, { type: "null" }),
            );
          }
          drawerCell.set(null);
        }}
        onSaveDrawer={saveDrawerValue}
      />
    </View>
  );
}
