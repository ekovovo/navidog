import { effect, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  Checkbox,
  CodeEditor,
  ErrorBanner,
  Icon,
  IconButton,
  LoadingIndicator,
  Tabs,
  TextInput,
} from "../../components";
import {
  nativeApi,
  type CheckConstraintInfo,
  type ColumnDraft,
  type Dialect,
  type ForeignKeyInfo,
  type IndexInfo,
  type SchemaDiffPlan,
  type TableDraft,
  type TableMetadata,
  type TriggerInfo,
} from "../../lib/native";
import { registerGlobalActionHandlers } from "../../lib/shortcuts";
import { connections, refreshAllObjects } from "../../stores/connections";
import { activeTabId, updateWorkspaceTab, type WorkspaceTab } from "../../stores/workspace";
import { DesignerSubTabs } from "./DesignerSubTabs";

function defaultTypeForDialect(dialect: Dialect): string {
  if (dialect === "sqlite") return "TEXT";
  if (dialect === "postgres") return "VARCHAR(255)";
  return "VARCHAR(255)";
}

function defaultIdTypeForDialect(dialect: Dialect): string {
  if (dialect === "sqlite") return "INTEGER";
  if (dialect === "postgres") return "BIGINT";
  return "BIGINT";
}

function createEmptyDraft(
  dialect: Dialect,
  database?: string | null,
  schema?: string | null,
): TableDraft {
  return {
    dialect,
    database: database ?? null,
    schema: schema ?? null,
    name: "new_table",
    engine: dialect === "mysql" || dialect === "mariadb" ? "InnoDB" : null,
    charset: dialect === "mysql" || dialect === "mariadb" ? "utf8mb4" : null,
    collation: null,
    comment: null,
    columns: [
      {
        originalName: null,
        name: "id",
        dataType: defaultIdTypeForDialect(dialect),
        nullable: false,
        primaryKey: true,
        autoIncrement: true,
        defaultValue: null,
        comment: null,
      },
    ],
    indexes: [],
    foreignKeys: [],
    checks: [],
    triggers: [],
  };
}

function metadataToDraft(meta: TableMetadata): TableDraft {
  return {
    dialect: meta.dialect,
    database: meta.database ?? null,
    schema: meta.schema ?? null,
    name: meta.name,
    engine: meta.engine ?? null,
    charset: meta.charset ?? null,
    collation: meta.collation ?? null,
    comment: meta.comment ?? null,
    columns: meta.columns.map((c) => ({
      originalName: c.name,
      name: c.name,
      dataType: c.dataType,
      nullable: c.nullable,
      primaryKey: c.primaryKey,
      autoIncrement: c.autoIncrement,
      defaultValue: c.defaultValue ?? null,
      comment: c.comment ?? null,
    })),
    indexes: meta.indexes.map((i) => ({ ...i, columns: [...i.columns] })),
    foreignKeys: meta.foreignKeys.map((fk) => ({
      ...fk,
      columns: [...fk.columns],
      refColumns: [...fk.refColumns],
    })),
    checks: meta.checks.map((c) => ({ ...c })),
    triggers: meta.triggers.map((tr) => ({ ...tr })),
  };
}

/**
 * Structured Table Designer with tabs for Columns, Indexes, Foreign Keys, Checks, Triggers,
 * Options, and live dialect DDL Preview (including transactional SQLite table rebuilds).
 */
export function TableDesigner(props: { tab: WorkspaceTab }) {
  const conn = () => connections().find((c) => c.id === props.tab.connectionId);
  const dialect = (): Dialect => conn()?.dialect ?? "sqlite";

  const beforeMeta = signal<TableMetadata | null>(null);
  const draft = signal<TableDraft>(
    createEmptyDraft(dialect(), props.tab.database ?? conn()?.database, props.tab.schema),
  );
  const activeSection = signal<
    "columns" | "indexes" | "fks" | "checks" | "triggers" | "options" | "sql"
  >("columns");
  const loading = signal(false);
  const saving = signal(false);
  const errorMsg = signal<string | null>(null);
  const successMsg = signal<string | null>(null);

  const loadExisting = async (name: string) => {
    const c = conn();
    if (!c) return;
    loading.set(true);
    errorMsg.set(null);
    try {
      const meta = await nativeApi.describeTable(
        c.id,
        name,
        props.tab.database ?? c.database ?? null,
        props.tab.schema ?? null,
      );
      beforeMeta.set(meta);
      draft.set(metadataToDraft(meta));
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      loading.set(false);
    }
  };

  if (props.tab.objectName) {
    void loadExisting(props.tab.objectName);
  }

  // Memoize native diffTable by `(beforeMeta, draft)` reference identity so multiple UI readers
  // in a single render share one native diff call instead of repeating ~6x per edit.
  let cachedBefore: TableMetadata | null | undefined = undefined;
  let cachedDraft: TableDraft | undefined = undefined;
  let cachedPlan: SchemaDiffPlan = { statements: [], requiresRebuild: false, warnings: [] };

  const diffPlan = (): SchemaDiffPlan => {
    const before = beforeMeta();
    const cur = draft();
    if (before === cachedBefore && cur === cachedDraft) {
      return cachedPlan;
    }
    cachedBefore = before;
    cachedDraft = cur;
    try {
      cachedPlan = nativeApi.diffTable(before, cur);
    } catch (err) {
      cachedPlan = {
        statements: [],
        requiresRebuild: false,
        warnings: [err instanceof Error ? err.message : String(err)],
      };
    }
    return cachedPlan;
  };

  const hasChanges = () => diffPlan().statements.length > 0;

  effect(() => {
    updateWorkspaceTab(props.tab.id, { dirty: hasChanges() });
  });

  const applyDraft = async () => {
    const c = conn();
    if (!c || !hasChanges()) return;
    saving.set(true);
    errorMsg.set(null);
    successMsg.set(null);
    try {
      const applied = await nativeApi.applyTableDraft(
        c.id,
        beforeMeta(),
        draft(),
        props.tab.database ?? c.database ?? null,
      );
      successMsg.set(`Applied ${applied.statements.length} DDL statement(s).`);
      const nextName = draft().name;
      updateWorkspaceTab(props.tab.id, {
        objectName: nextName,
        title: t("designer.table_title_edit", { name: nextName }),
        dirty: false,
      });
      await loadExisting(nextName);
      await refreshAllObjects(c.id, props.tab.database ?? c.database ?? null, props.tab.schema ?? null);
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      saving.set(false);
    }
  };

  effect(() => {
    if (activeTabId() !== props.tab.id) return;
    registerGlobalActionHandlers({
      onSaveOrApply: () => void applyDraft(),
    });
  });

  const updateColumn = (idx: number, patch: Partial<ColumnDraft>) => {
    draft.update((d) => ({
      ...d,
      columns: d.columns.map((c, i) => (i === idx ? { ...c, ...patch } : c)),
    }));
  };

  const addColumn = () => {
    draft.update((d) => ({
      ...d,
      columns: [
        ...d.columns,
        {
          originalName: null,
          name: `col_${d.columns.length + 1}`,
          dataType: defaultTypeForDialect(d.dialect),
          nullable: true,
          primaryKey: false,
          autoIncrement: false,
          defaultValue: null,
          comment: null,
        },
      ],
    }));
  };

  const moveColumn = (idx: number, delta: -1 | 1) => {
    draft.update((d) => {
      const target = idx + delta;
      if (target < 0 || target >= d.columns.length) return d;
      const next = [...d.columns];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return { ...d, columns: next };
    });
  };

  const removeColumn = (idx: number) => {
    draft.update((d) => ({ ...d, columns: d.columns.filter((_, i) => i !== idx) }));
  };

  const addIndex = () => {
    const firstCol = draft().columns[0]?.name ?? "id";
    draft.update((d) => ({
      ...d,
      indexes: [
        ...d.indexes,
        {
          name: `idx_${d.name}_${d.indexes.length + 1}`,
          columns: [firstCol],
          unique: false,
          primary: false,
          method: null,
        },
      ],
    }));
  };

  const updateIndex = (idx: number, patch: Partial<IndexInfo>) => {
    draft.update((d) => ({
      ...d,
      indexes: d.indexes.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    }));
  };

  const addFk = () => {
    const firstCol = draft().columns[0]?.name ?? "id";
    draft.update((d) => ({
      ...d,
      foreignKeys: [
        ...d.foreignKeys,
        {
          name: `fk_${d.name}_${d.foreignKeys.length + 1}`,
          columns: [firstCol],
          refSchema: d.schema ?? null,
          refTable: "",
          refColumns: ["id"],
          onUpdate: null,
          onDelete: null,
        },
      ],
    }));
  };

  const updateFk = (idx: number, patch: Partial<ForeignKeyInfo>) => {
    draft.update((d) => ({
      ...d,
      foreignKeys: d.foreignKeys.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    }));
  };

  const addCheck = () => {
    draft.update((d) => ({
      ...d,
      checks: [
        ...d.checks,
        { name: `chk_${d.name}_${d.checks.length + 1}`, expression: "" },
      ],
    }));
  };

  const updateCheck = (idx: number, patch: Partial<CheckConstraintInfo>) => {
    draft.update((d) => ({
      ...d,
      checks: d.checks.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    }));
  };

  const addTrigger = () => {
    draft.update((d) => ({
      ...d,
      triggers: [
        ...d.triggers,
        {
          name: `trg_${d.name}_${d.triggers.length + 1}`,
          timing: "AFTER",
          event: "INSERT",
          body: "BEGIN\n  -- trigger body\nEND",
        },
      ],
    }));
  };

  const updateTrigger = (idx: number, patch: Partial<TriggerInfo>) => {
    draft.update((d) => ({
      ...d,
      triggers: d.triggers.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    }));
  };

  return (
    <View class="flex-1 bg-background" testID="table-designer">
      {/* Header toolbar */}
      <View class="flex-row items-center justify-between gap-2 border-b border-border bg-surface-subtle px-3 py-2">
        <View class="flex-row items-center gap-2">
          <Icon name="wrench" size={14} tone="primary" />
          <Text class="text-xs font-medium text-muted-foreground">{t("designer.table_name_label")}</Text>
          <TextInput
            value={draft().name}
            onChange={(v) => draft.update((d) => ({ ...d, name: v }))}
            monospace
            class="w-48"
          />
          <Badge label={dialect().toUpperCase()} tone="neutral" />
          <If when={diffPlan().requiresRebuild}>
            <Badge label="SQLite Rebuild" tone="warning" />
          </If>
          <If when={loading()}>
            <LoadingIndicator label={t("app.loading")} />
          </If>
          <If when={saving()}>
            <LoadingIndicator label={t("app.saving")} />
          </If>
        </View>

        <View class="flex-row items-center gap-1.5">
          <Button
            size="xs"
            variant="ghost"
            label={t("designer.tab_sql_preview")}
            onPress={() => activeSection.set("sql")}
          />
          <Button
            size="xs"
            variant="primary"
            busy={saving()}
            disabled={!hasChanges() || loading()}
            label={t("common.apply")}
            onPress={() => void applyDraft()}
          />
        </View>
      </View>

      {/* Banners */}
      <If when={diffPlan().requiresRebuild}>
        <View class="flex-row items-center gap-1.5 border-b border-warning/30 bg-warning/10 px-3 py-1.5">
          <Icon name="alert-triangle" size={13} tone="warning" />
          <Text class="text-xs text-warning">{t("designer.sqlite_rebuild_notice")}</Text>
        </View>
      </If>
      <If when={errorMsg()}>
        {(err) => (
          <ErrorBanner message={err()} mono onDismiss={() => errorMsg.set(null)} />
        )}
      </If>
      <If when={successMsg()}>
        {(msg) => (
          <View class="flex-row items-center justify-between border-b border-success/30 bg-success/10 px-3 py-1.5">
            <Text class="flex-1 text-xs text-success">{msg()}</Text>
            <IconButton icon="x" size="xs" accessibilityLabel={t("common.close")} onPress={() => successMsg.set(null)} />
          </View>
        )}
      </If>

      {/* Section tabs */}
      <View class="border-b border-border bg-surface-subtle/60 px-3">
        <Tabs
          variant="underline"
          value={activeSection()}
          items={[
            { id: "columns", label: t("designer.tab_columns"), badge: String(draft().columns.length) },
            { id: "indexes", label: t("designer.tab_indexes"), badge: String(draft().indexes.length) },
            { id: "fks", label: t("designer.tab_foreign_keys"), badge: String(draft().foreignKeys.length) },
            { id: "checks", label: t("designer.tab_checks"), badge: String(draft().checks.length) },
            { id: "triggers", label: t("designer.tab_triggers"), badge: String(draft().triggers.length) },
            { id: "options", label: t("designer.tab_options") },
            {
              id: "sql",
              label: t("designer.tab_sql_preview"),
              badge: hasChanges() ? String(diffPlan().statements.length) : undefined,
            },
          ]}
          onChange={(id) =>
            activeSection.set(
              id as "columns" | "indexes" | "fks" | "checks" | "triggers" | "options" | "sql",
            )
          }
        />
      </View>

      {/* COLUMNS TAB */}
      <If when={activeSection() === "columns"}>
        <View class="flex-1">
          <View class="flex-row items-center justify-between border-b border-border/60 px-3 py-1.5">
            <Text class="text-xs text-muted-foreground">
              {draft().columns.length} column(s)
            </Text>
            <Button size="xs" variant="outline" icon="plus" label={t("designer.add_column")} onPress={addColumn} />
          </View>
          <Scroll class="flex-1 p-3">
            <View class="gap-2">
              <Each of={draft().columns} key={(_, i) => String(i)}>
                {(col, i) => (
                  <View class="flex-row flex-wrap items-center gap-2 rounded-md border border-border bg-surface-subtle/40 p-2">
                    <TextInput
                      value={col().name}
                      onChange={(v) => updateColumn(i(), { name: v })}
                      placeholder={t("designer.col_name")}
                      monospace
                      class="w-36"
                    />
                    <TextInput
                      value={col().dataType}
                      onChange={(v) => updateColumn(i(), { dataType: v })}
                      placeholder={t("designer.col_type")}
                      monospace
                      class="w-36"
                    />
                    <TextInput
                      value={col().defaultValue ?? ""}
                      onChange={(v) => updateColumn(i(), { defaultValue: v || null })}
                      placeholder={t("designer.col_default")}
                      monospace
                      class="w-28"
                    />
                    <Checkbox
                      checked={col().nullable}
                      onChange={(v) => updateColumn(i(), { nullable: v })}
                      label={t("designer.col_nullable")}
                    />
                    <Checkbox
                      checked={col().primaryKey}
                      onChange={(v) => updateColumn(i(), { primaryKey: v, nullable: v ? false : col().nullable })}
                      label="PK"
                    />
                    <Checkbox
                      checked={col().autoIncrement}
                      onChange={(v) => updateColumn(i(), { autoIncrement: v })}
                      label="AI"
                    />
                    <TextInput
                      value={col().comment ?? ""}
                      onChange={(v) => updateColumn(i(), { comment: v || null })}
                      placeholder={t("designer.col_comment")}
                      class="min-w-28 flex-1"
                    />
                    <View class="flex-row items-center gap-0.5">
                      <IconButton
                        icon="arrow-up"
                        size="xs"
                        disabled={i() === 0}
                        accessibilityLabel={t("designer.move_up")}
                        onPress={() => moveColumn(i(), -1)}
                      />
                      <IconButton
                        icon="arrow-down"
                        size="xs"
                        disabled={i() === draft().columns.length - 1}
                        accessibilityLabel={t("designer.move_down")}
                        onPress={() => moveColumn(i(), 1)}
                      />
                      <IconButton
                        icon="trash"
                        size="xs"
                        disabled={draft().columns.length <= 1}
                        accessibilityLabel={t("common.delete")}
                        onPress={() => removeColumn(i())}
                      />
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>

      <DesignerSubTabs
        activeSection={activeSection()}
        dialect={dialect()}
        draft={draft()}
        diffPlan={diffPlan()}
        hasChanges={hasChanges()}
        onAddIndex={addIndex}
        onUpdateIndex={updateIndex}
        onRemoveIndex={(i) =>
          draft.update((d) => ({ ...d, indexes: d.indexes.filter((_, j) => j !== i) }))
        }
        onAddFk={addFk}
        onUpdateFk={updateFk}
        onRemoveFk={(i) =>
          draft.update((d) => ({ ...d, foreignKeys: d.foreignKeys.filter((_, j) => j !== i) }))
        }
        onAddCheck={addCheck}
        onUpdateCheck={updateCheck}
        onRemoveCheck={(i) =>
          draft.update((d) => ({ ...d, checks: d.checks.filter((_, j) => j !== i) }))
        }
        onAddTrigger={addTrigger}
        onUpdateTrigger={updateTrigger}
        onRemoveTrigger={(i) =>
          draft.update((d) => ({ ...d, triggers: d.triggers.filter((_, j) => j !== i) }))
        }
        onPatchDraft={(patch) => draft.update((d) => ({ ...d, ...patch }))}
      />
    </View>
  );
}
