import { Scroll, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  Button,
  Checkbox,
  CodeEditor,
  IconButton,
  Select,
  Separator,
  TextInput,
} from "../../components";
import type {
  CheckConstraintInfo,
  Dialect,
  ForeignKeyInfo,
  IndexInfo,
  SchemaDiffPlan,
  TableDraft,
  TriggerInfo,
} from "../../lib/native";

const FK_ACTIONS = [
  { value: "", label: "(Default)" },
  { value: "NO ACTION", label: "NO ACTION" },
  { value: "RESTRICT", label: "RESTRICT" },
  { value: "CASCADE", label: "CASCADE" },
  { value: "SET NULL", label: "SET NULL" },
  { value: "SET DEFAULT", label: "SET DEFAULT" },
];

const TRIGGER_TIMINGS = [
  { value: "BEFORE", label: "BEFORE" },
  { value: "AFTER", label: "AFTER" },
  { value: "INSTEAD OF", label: "INSTEAD OF" },
];

const TRIGGER_EVENTS = [
  { value: "INSERT", label: "INSERT" },
  { value: "UPDATE", label: "UPDATE" },
  { value: "DELETE", label: "DELETE" },
];

export interface DesignerSubTabsProps {
  activeSection: string;
  dialect: Dialect;
  draft: TableDraft;
  diffPlan: SchemaDiffPlan;
  hasChanges: boolean;
  onAddIndex: () => void;
  onUpdateIndex: (idx: number, patch: Partial<IndexInfo>) => void;
  onRemoveIndex: (idx: number) => void;
  onAddFk: () => void;
  onUpdateFk: (idx: number, patch: Partial<ForeignKeyInfo>) => void;
  onRemoveFk: (idx: number) => void;
  onAddCheck: () => void;
  onUpdateCheck: (idx: number, patch: Partial<CheckConstraintInfo>) => void;
  onRemoveCheck: (idx: number) => void;
  onAddTrigger: () => void;
  onUpdateTrigger: (idx: number, patch: Partial<TriggerInfo>) => void;
  onRemoveTrigger: (idx: number) => void;
  onPatchDraft: (patch: Partial<TableDraft>) => void;
}

/** Secondary editor tabs for TableDesigner: Indexes, Foreign Keys, Checks, Triggers, Options, SQL Preview. */
export function DesignerSubTabs(props: DesignerSubTabsProps) {
  return (
    <>
      {/* INDEXES TAB */}
      <If when={props.activeSection === "indexes"}>
        <View class="flex-1">
          <View class="flex-row justify-end border-b border-border/60 px-3 py-1.5">
            <Button size="xs" variant="outline" icon="plus" label={t("designer.add_index")} onPress={props.onAddIndex} />
          </View>
          <Scroll class="flex-1 p-3">
            <View class="gap-2">
              <Each of={props.draft.indexes} key={(_, i) => String(i)}>
                {(idxItem, i) => (
                  <View class="flex-row flex-wrap items-center gap-2 rounded-md border border-border bg-surface-subtle/40 p-2">
                    <TextInput
                      value={idxItem().name}
                      onChange={(v) => props.onUpdateIndex(i(), { name: v })}
                      placeholder={t("designer.idx_name")}
                      monospace
                      class="w-44"
                    />
                    <TextInput
                      value={idxItem().columns.join(", ")}
                      onChange={(v) =>
                        props.onUpdateIndex(i(), {
                          columns: v.split(",").map((s) => s.trim()).filter(Boolean),
                        })
                      }
                      placeholder="col1, col2"
                      monospace
                      class="flex-1"
                    />
                    <Checkbox
                      checked={idxItem().unique}
                      onChange={(v) => props.onUpdateIndex(i(), { unique: v })}
                      label={t("designer.idx_unique")}
                    />
                    <TextInput
                      value={idxItem().method ?? ""}
                      onChange={(v) => props.onUpdateIndex(i(), { method: v || null })}
                      placeholder="BTREE"
                      monospace
                      class="w-24"
                    />
                    <IconButton
                      icon="trash"
                      size="xs"
                      accessibilityLabel={t("common.delete")}
                      onPress={() => props.onRemoveIndex(i())}
                    />
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>

      {/* FOREIGN KEYS TAB */}
      <If when={props.activeSection === "fks"}>
        <View class="flex-1">
          <View class="flex-row justify-end border-b border-border/60 px-3 py-1.5">
            <Button size="xs" variant="outline" icon="plus" label={t("designer.add_fk")} onPress={props.onAddFk} />
          </View>
          <Scroll class="flex-1 p-3">
            <View class="gap-2">
              <Each of={props.draft.foreignKeys} key={(_, i) => String(i)}>
                {(fk, i) => (
                  <View class="gap-2 rounded-md border border-border bg-surface-subtle/40 p-2.5">
                    <View class="flex-row flex-wrap items-center gap-2">
                      <TextInput
                        value={fk().name}
                        onChange={(v) => props.onUpdateFk(i(), { name: v })}
                        placeholder={t("designer.fk_name")}
                        monospace
                        class="w-40"
                      />
                      <TextInput
                        value={fk().columns.join(", ")}
                        onChange={(v) =>
                          props.onUpdateFk(i(), {
                            columns: v.split(",").map((s) => s.trim()).filter(Boolean),
                          })
                        }
                        placeholder={t("designer.fk_columns")}
                        monospace
                        class="w-36"
                      />
                      <Text class="text-xs text-muted-foreground">→</Text>
                      <TextInput
                        value={fk().refTable}
                        onChange={(v) => props.onUpdateFk(i(), { refTable: v })}
                        placeholder={t("designer.fk_ref_table")}
                        monospace
                        class="w-36"
                      />
                      <TextInput
                        value={fk().refColumns.join(", ")}
                        onChange={(v) =>
                          props.onUpdateFk(i(), {
                            refColumns: v.split(",").map((s) => s.trim()).filter(Boolean),
                          })
                        }
                        placeholder={t("designer.fk_ref_columns")}
                        monospace
                        class="w-32"
                      />
                      <IconButton
                        icon="trash"
                        size="xs"
                        accessibilityLabel={t("common.delete")}
                        onPress={() => props.onRemoveFk(i())}
                      />
                    </View>
                    <View class="flex-row items-center gap-3">
                      <Text class="text-[11px] text-muted-foreground">{t("designer.fk_on_update")}</Text>
                      <Select
                        value={fk().onUpdate ?? ""}
                        options={FK_ACTIONS}
                        onChange={(v) => props.onUpdateFk(i(), { onUpdate: v || null })}
                        accessibilityLabel="On update action"
                      />
                      <Text class="text-[11px] text-muted-foreground">{t("designer.fk_on_delete")}</Text>
                      <Select
                        value={fk().onDelete ?? ""}
                        options={FK_ACTIONS}
                        onChange={(v) => props.onUpdateFk(i(), { onDelete: v || null })}
                        accessibilityLabel="On delete action"
                      />
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>

      {/* CHECK CONSTRAINTS TAB */}
      <If when={props.activeSection === "checks"}>
        <View class="flex-1">
          <View class="flex-row justify-end border-b border-border/60 px-3 py-1.5">
            <Button size="xs" variant="outline" icon="plus" label={t("designer.add_check")} onPress={props.onAddCheck} />
          </View>
          <Scroll class="flex-1 p-3">
            <View class="gap-2">
              <Each of={props.draft.checks} key={(_, i) => String(i)}>
                {(chk, i) => (
                  <View class="flex-row items-center gap-2 rounded-md border border-border bg-surface-subtle/40 p-2">
                    <TextInput
                      value={chk().name}
                      onChange={(v) => props.onUpdateCheck(i(), { name: v })}
                      placeholder={t("designer.check_name")}
                      monospace
                      class="w-44"
                    />
                    <TextInput
                      value={chk().expression}
                      onChange={(v) => props.onUpdateCheck(i(), { expression: v })}
                      placeholder="price >= 0"
                      monospace
                      class="flex-1"
                    />
                    <IconButton
                      icon="trash"
                      size="xs"
                      accessibilityLabel={t("common.delete")}
                      onPress={() => props.onRemoveCheck(i())}
                    />
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>

      {/* TRIGGERS TAB */}
      <If when={props.activeSection === "triggers"}>
        <View class="flex-1">
          <View class="flex-row justify-end border-b border-border/60 px-3 py-1.5">
            <Button size="xs" variant="outline" icon="plus" label={t("designer.add_trigger")} onPress={props.onAddTrigger} />
          </View>
          <Scroll class="flex-1 p-3">
            <View class="gap-3">
              <Each of={props.draft.triggers} key={(_, i) => String(i)}>
                {(tr, i) => (
                  <View class="gap-2 rounded-md border border-border bg-surface-subtle/40 p-2.5">
                    <View class="flex-row items-center gap-2">
                      <TextInput
                        value={tr().name}
                        onChange={(v) => props.onUpdateTrigger(i(), { name: v })}
                        placeholder={t("designer.trigger_name")}
                        monospace
                        class="flex-1"
                      />
                      <Select
                        value={tr().timing}
                        options={TRIGGER_TIMINGS}
                        onChange={(v) => props.onUpdateTrigger(i(), { timing: v ?? "AFTER" })}
                        accessibilityLabel="Trigger timing"
                      />
                      <Select
                        value={tr().event}
                        options={TRIGGER_EVENTS}
                        onChange={(v) => props.onUpdateTrigger(i(), { event: v ?? "INSERT" })}
                        accessibilityLabel="Trigger event"
                      />
                      <IconButton
                        icon="trash"
                        size="xs"
                        accessibilityLabel={t("common.delete")}
                        onPress={() => props.onRemoveTrigger(i())}
                      />
                    </View>
                    <View class="h-28 overflow-hidden rounded border border-border">
                      <CodeEditor
                        value={tr().body}
                        language="sql"
                        onChange={({ value }) => props.onUpdateTrigger(i(), { body: value })}
                      />
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>

      {/* OPTIONS TAB */}
      <If when={props.activeSection === "options"}>
        <Scroll class="flex-1 p-4">
          <View class="max-w-lg gap-3">
            <If when={props.dialect === "mysql" || props.dialect === "mariadb"}>
              <View class="gap-1">
                <Text class="text-xs font-medium text-foreground">{t("designer.table_engine_label")}</Text>
                <TextInput
                  value={props.draft.engine ?? ""}
                  onChange={(v) => props.onPatchDraft({ engine: v || null })}
                  placeholder="InnoDB"
                />
              </View>
              <View class="gap-1">
                <Text class="text-xs font-medium text-foreground">{t("designer.table_charset_label")}</Text>
                <TextInput
                  value={props.draft.charset ?? ""}
                  onChange={(v) => props.onPatchDraft({ charset: v || null })}
                  placeholder="utf8mb4"
                />
              </View>
            </If>
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">{t("designer.table_comment_label")}</Text>
              <TextInput
                value={props.draft.comment ?? ""}
                onChange={(v) => props.onPatchDraft({ comment: v || null })}
                placeholder={t("common.comment")}
              />
            </View>
          </View>
        </Scroll>
      </If>

      {/* LIVE SQL PREVIEW TAB */}
      <If when={props.activeSection === "sql"}>
        <View class="flex-1 p-3">
          <If when={!props.hasChanges}>
            <View class="flex-1 items-center justify-center">
              <Text class="text-xs text-muted-foreground">{t("designer.no_ddl_changes")}</Text>
            </View>
          </If>
          <If when={props.hasChanges}>
            <View class="flex-1 gap-2">
              <If when={props.diffPlan.warnings.length > 0}>
                <View class="gap-1 rounded-md border border-warning/40 bg-warning/10 p-2">
                  <Each of={props.diffPlan.warnings} key={(w) => w}>
                    {(w) => <Text class="text-xs text-warning">• {w()}</Text>}
                  </Each>
                </View>
              </If>
              <Separator />
              <View class="flex-1 overflow-hidden rounded-md border border-border">
                <CodeEditor
                  value={props.diffPlan.statements.join(";\n\n") + ";"}
                  language="sql"
                  readOnly
                />
              </View>
            </View>
          </If>
        </View>
      </If>
    </>
  );
}
