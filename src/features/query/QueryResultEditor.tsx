import { effect, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  DataGrid,
  IconButton,
  ModalDialog,
  Separator,
  type DatasetMutationSummary,
} from "../../components";
import {
  nativeApi,
  type Dialect,
  type QueryResultSet,
} from "../../lib/native";
import { getConnectionById } from "../../stores/connections";

export interface QueryResultEditorProps {
  result: QueryResultSet;
  connectionId: string;
  database: string | null;
  schema: string | null;
  dialect: Dialect;
  onApplied: (statement: string) => Promise<void>;
}

/**
 * Editable DataGrid for single-table SELECT query results backed directly by the
 * in-process Rust `GridDataset` (transactional staged edits, SQL preview, apply/discard).
 */
export function QueryResultEditor(props: QueryResultEditorProps) {
  const datasetRev = signal(1);
  const rowCount = signal(props.result.rowCount);
  const pendingChangeCount = signal(0);
  const selectedRows = signal<number[]>([]);
  const applying = signal(false);
  const errorMsg = signal<string | null>(null);
  const previewOpen = signal(false);
  const previewSqlLines = signal<string[]>([]);

  // Sync local summary signals from the native Rust dataset (preserving staged edits across tab switches)
  effect(() => {
    const res = props.result;
    const dsId = res.datasetId;
    if (dsId != null) {
      try {
        const stats = nativeApi.datasetStats(dsId);
        datasetRev.set(stats.rev);
        rowCount.set(stats.rowCount);
        pendingChangeCount.set(stats.pendingChanges);
      } catch {
        datasetRev.set(1);
        rowCount.set(res.rowCount);
        pendingChangeCount.set(0);
      }
    } else {
      datasetRev.set(1);
      rowCount.set(res.rowCount);
      pendingChangeCount.set(0);
    }
    selectedRows.set([]);
    errorMsg.set(null);
  });

  const editableTable = () => props.result.editableTable ?? null;
  const effectiveSchema = () => props.result.editableSchema ?? props.schema ?? null;
  const canEdit = () =>
    Boolean(editableTable() && props.connectionId && props.result.datasetId != null);

  const applyMutationStats = (stats: DatasetMutationSummary) => {
    datasetRev.set(stats.rev);
    rowCount.set(stats.rowCount);
    pendingChangeCount.set(stats.pendingChanges);
  };

  const addNewRow = () => {
    const dsId = props.result.datasetId;
    if (dsId == null) return;
    applyMutationStats(nativeApi.addDatasetRow(dsId));
  };

  const duplicateRowAt = (rowIdx: number) => {
    const dsId = props.result.datasetId;
    if (dsId == null) return;
    applyMutationStats(nativeApi.duplicateDatasetRow(dsId, rowIdx));
  };

  const deleteRowsByIndex = (indices: number[]) => {
    const dsId = props.result.datasetId;
    if (dsId == null || indices.length === 0) return;
    applyMutationStats(nativeApi.deleteDatasetRows(dsId, indices, false));
  };

  const deleteSelectedRows = () => {
    const rowsToDelete = selectedRows();
    if (rowsToDelete.length === 0) return;
    deleteRowsByIndex(rowsToDelete);
  };

  const discardChanges = () => {
    const dsId = props.result.datasetId;
    if (dsId == null) return;
    applyMutationStats(nativeApi.discardDatasetChanges(dsId));
    errorMsg.set(null);
  };

  const openSqlPreview = () => {
    const table = editableTable();
    const dsId = props.result.datasetId;
    if (!table || dsId == null || pendingChangeCount() === 0) return;
    try {
      const stmts = nativeApi.previewDatasetChanges(dsId, props.dialect, effectiveSchema(), table);
      if (stmts.length === 0) return;
      previewSqlLines.set(stmts);
      previewOpen.set(true);
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  const applyChanges = async () => {
    const table = editableTable();
    const dsId = props.result.datasetId;
    if (!table || !props.connectionId || dsId == null || pendingChangeCount() === 0) return;
    applying.set(true);
    errorMsg.set(null);
    try {
      await nativeApi.applyDatasetChanges(
        props.connectionId,
        dsId,
        table,
        props.database,
        effectiveSchema(),
      );
      // Sync cleared pending state immediately so a refresh failure cannot replay committed inserts.
      if (props.result.datasetId === dsId) {
        applyMutationStats(nativeApi.datasetStats(dsId));
      }
      previewOpen.set(false);
      await props.onApplied(props.result.statement);
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      applying.set(false);
    }
  };

  return (
    <View class="flex-1 bg-background">
      <If when={errorMsg()}>
        {(err) => (
          <View class="flex-row items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1">
            <Text class="flex-1 font-mono text-[11px] text-destructive">{err()}</Text>
            <IconButton
              icon="x"
              size="xs"
              accessibilityLabel={t("common.close")}
              onPress={() => errorMsg.set(null)}
            />
          </View>
        )}
      </If>

      <DataGrid
        datasetId={props.result.datasetId ?? null}
        datasetRev={datasetRev()}
        rowCount={rowCount()}
        columns={props.result.columns}
        dialect={props.dialect}
        tableName={editableTable() ?? "query_result"}
        connectionName={getConnectionById(props.connectionId)?.name ?? null}
        database={props.database}
        schema={effectiveSchema()}
        editable={canEdit() && !applying()}
        onDatasetMutated={canEdit() ? applyMutationStats : undefined}
        onSelectionChange={(_, multi) => selectedRows.set(multi)}
        onInsertRow={canEdit() ? addNewRow : undefined}
        onDuplicateRow={canEdit() ? duplicateRowAt : undefined}
        onDeleteRows={canEdit() ? deleteRowsByIndex : undefined}
      />

      <If when={canEdit()}>
        <View class="h-10 flex-row items-center justify-between gap-2 border-t border-hairline bg-surface-subtle/90 px-2.5">
          <View class="flex-row items-center gap-0.5">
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
              onPress={() => void applyChanges()}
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
          </View>

          <View class="flex-row items-center gap-2">
            <Badge
              label={
                effectiveSchema()
                  ? `${effectiveSchema()}.${editableTable()}`
                  : editableTable()!
              }
              tone="neutral"
            />
            <Text class="font-mono text-[11px] text-muted-foreground">
              {rowCount()} rows · {props.result.elapsedMs} ms
            </Text>
          </View>
        </View>
      </If>

      <ModalDialog
        open={previewOpen()}
        onClose={() => previewOpen.set(false)}
        title={t("common.preview_sql")}
        size="lg"
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              label={t("common.cancel")}
              onPress={() => previewOpen.set(false)}
            />
            <Button
              variant="primary"
              size="sm"
              busy={applying()}
              label={t("grid.apply_changes")}
              onPress={() => void applyChanges()}
            />
          </View>
        }
      >
        <Scroll class="max-h-72 rounded-md border border-border bg-surface-subtle p-3">
          <Text class="font-mono text-xs text-foreground">
            {previewSqlLines().join("\n")}
          </Text>
        </Scroll>
      </ModalDialog>
    </View>
  );
}
