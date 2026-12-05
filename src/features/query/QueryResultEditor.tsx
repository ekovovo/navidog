import { effect, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  DataGrid,
  IconButton,
  ModalDialog,
  Separator,
  type StagedRowVisuals,
} from "../../components";
import {
  nativeApi,
  parseCellFromInput,
  type CellValue,
  type Dialect,
  type QueryResultSet,
  type RowChange,
} from "../../lib/native";
import { getConnectionById } from "../../stores/connections";

interface PendingInsertRow {
  tempId: number;
  cells: CellValue[];
}

export interface QueryResultEditorProps {
  result: QueryResultSet;
  connectionId: string;
  database: string | null;
  schema: string | null;
  dialect: Dialect;
  onApplied: (statement: string) => Promise<void>;
}

/**
 * Editable DataGrid for single-table SELECT query results, mirroring TableViewer's
 * transactional staged edits (cell edit, insert, duplicate, delete, SQL preview, apply/discard).
 */
export function QueryResultEditor(props: QueryResultEditorProps) {
  const cellOverrides = signal<Map<string, CellValue>>(new Map());
  const deletedBaseRows = signal<Set<number>>(new Set());
  const insertedRows = signal<PendingInsertRow[]>([]);
  const selectedRows = signal<number[]>([]);
  const applying = signal(false);
  const errorMsg = signal<string | null>(null);
  const previewOpen = signal(false);
  const previewSqlLines = signal<string[]>([]);
  let nextInsertId = 1;

  // Reset staged edits whenever a fresh result object arrives
  effect(() => {
    void props.result;
    cellOverrides.set(new Map());
    deletedBaseRows.set(new Set());
    insertedRows.set([]);
    selectedRows.set([]);
    errorMsg.set(null);
  });

  const editableTable = () => props.result.editableTable ?? null;
  const effectiveSchema = () => props.result.editableSchema ?? props.schema ?? null;
  const canEdit = () => Boolean(editableTable() && props.connectionId);

  const mergedRows = (): CellValue[][] => {
    const base = props.result.rows;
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
    const baseLen = props.result.rows.length;
    const insertedSet = new Set<number>();
    insertedRows().forEach((_, i) => insertedSet.add(baseLen + i));
    return {
      deletedRows: deletedBaseRows(),
      insertedRows: insertedSet,
      dirtyCells: new Set<string>(cellOverrides().keys()),
    };
  };

  const buildRowChanges = (): RowChange[] => {
    const cols = props.result.columns;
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

    for (const rIdx of deleted) {
      const origRow = props.result.rows[rIdx];
      if (!origRow) continue;
      changes.push({ kind: "delete", key: rowKeyMap(origRow) });
    }

    const modifiedRows = new Set<number>();
    for (const key of overrides.keys()) {
      const rIdx = Number(key.split(":")[0]);
      if (!deleted.has(rIdx)) modifiedRows.add(rIdx);
    }
    for (const rIdx of modifiedRows) {
      const origRow = props.result.rows[rIdx];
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

  const handleCellEdit = (row: number, col: number, value: CellValue) => {
    const baseLen = props.result.rows.length;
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

  const addNewRow = () => {
    const cols = props.result.columns;
    if (cols.length === 0) return;
    insertedRows.update((list) => [
      ...list,
      { tempId: nextInsertId++, cells: cols.map(() => ({ type: "null" })) },
    ]);
  };

  const duplicateRowAt = (rowIdx: number) => {
    const src = mergedRows()[rowIdx];
    if (!src) return;
    insertedRows.update((list) => [
      ...list,
      { tempId: nextInsertId++, cells: src.map((c) => ({ ...c })) },
    ]);
  };

  const handleBatchPaste = (patches: Array<{ row: number; col: number; text: string | null }>) => {
    const cols = props.result.columns;
    for (const p of patches) {
      if (p.col < 0 || p.col >= cols.length) continue;
      const current = mergedRows()[p.row]?.[p.col];
      const nextVal: CellValue =
        p.text === null ? { type: "null" } : parseCellFromInput(p.text, current);
      while (p.row >= mergedRows().length) {
        addNewRow();
      }
      handleCellEdit(p.row, p.col, nextVal);
    }
  };

  const deleteRowsByIndex = (indices: number[]) => {
    const baseLen = props.result.rows.length;
    const baseToDelete = new Set(deletedBaseRows());
    const insToDelete = new Set<number>();
    for (const r of indices) {
      if (r < baseLen) baseToDelete.add(r);
      else insToDelete.add(r - baseLen);
    }
    deletedBaseRows.set(baseToDelete);
    if (insToDelete.size > 0) {
      insertedRows.update((list) => list.filter((_, idx) => !insToDelete.has(idx)));
    }
  };

  const deleteSelectedRows = () => {
    const rowsToDelete = selectedRows();
    if (rowsToDelete.length === 0) return;
    deleteRowsByIndex(rowsToDelete);
  };

  const discardChanges = () => {
    cellOverrides.set(new Map());
    deletedBaseRows.set(new Set());
    insertedRows.set([]);
    errorMsg.set(null);
  };

  const openSqlPreview = () => {
    const table = editableTable();
    if (!table) return;
    const changes = buildRowChanges();
    if (changes.length === 0) return;
    try {
      const stmts = nativeApi.previewChanges(props.dialect, effectiveSchema(), table, changes);
      previewSqlLines.set(stmts);
      previewOpen.set(true);
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  const applyChanges = async () => {
    const table = editableTable();
    if (!table || !props.connectionId) return;
    const changes = buildRowChanges();
    if (changes.length === 0) return;
    applying.set(true);
    errorMsg.set(null);
    try {
      await nativeApi.applyChanges(
        props.connectionId,
        table,
        changes,
        props.database,
        effectiveSchema(),
      );
      previewOpen.set(false);
      discardChanges();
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
        columns={props.result.columns}
        rows={mergedRows()}
        originalRows={props.result.rows}
        dialect={props.dialect}
        tableName={editableTable() ?? "query_result"}
        connectionName={getConnectionById(props.connectionId)?.name ?? null}
        database={props.database}
        schema={effectiveSchema()}
        editable={canEdit() && !applying()}
        stagedVisuals={canEdit() ? stagedVisuals() : undefined}
        onCellEdit={canEdit() ? handleCellEdit : undefined}
        onBatchPaste={canEdit() ? handleBatchPaste : undefined}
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
              {props.result.rows.length} rows · {props.result.elapsedMs} ms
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
