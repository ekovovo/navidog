import { Text, View } from "nsh";
import type { EditorCompletionItem, EditorRef } from "nsh/base";
import { t } from "nsh/i18n";
import { Button, CodeEditor, IconButton, Select, TextInput } from "../../components";
import type { FilterCondition, FilterOperator, ResultColumn } from "../../lib/native";

export const FILTER_OPERATORS: { value: FilterOperator; label: string }[] = [
  { value: "eq", label: "=" },
  { value: "neq", label: "!=" },
  { value: "gt", label: ">" },
  { value: "gte", label: ">=" },
  { value: "lt", label: "<" },
  { value: "lte", label: "<=" },
  { value: "contains", label: "CONTAINS" },
  { value: "startsWith", label: "STARTS WITH" },
  { value: "endsWith", label: "ENDS WITH" },
  { value: "in", label: "IN" },
  { value: "isNull", label: "IS NULL" },
  { value: "isNotNull", label: "IS NOT NULL" },
];

const WHERE_KEYWORDS: Array<{ label: string; insertText: string; kind: "keyword" | "function" }> = [
  { label: "AND", insertText: "AND ", kind: "keyword" },
  { label: "OR", insertText: "OR ", kind: "keyword" },
  { label: "NOT", insertText: "NOT ", kind: "keyword" },
  { label: "IN", insertText: "IN ()", kind: "keyword" },
  { label: "IS NULL", insertText: "IS NULL", kind: "keyword" },
  { label: "IS NOT NULL", insertText: "IS NOT NULL", kind: "keyword" },
  { label: "LIKE", insertText: "LIKE ''", kind: "keyword" },
  { label: "ILIKE", insertText: "ILIKE ''", kind: "keyword" },
  { label: "BETWEEN", insertText: "BETWEEN ", kind: "keyword" },
  { label: "TRUE", insertText: "TRUE", kind: "keyword" },
  { label: "FALSE", insertText: "FALSE", kind: "keyword" },
  { label: "NULL", insertText: "NULL", kind: "keyword" },
  { label: "LOWER()", insertText: "LOWER()", kind: "function" },
  { label: "UPPER()", insertText: "UPPER()", kind: "function" },
  { label: "COALESCE()", insertText: "COALESCE()", kind: "function" },
];

export interface TableFilterBarProps {
  rawWhere: string;
  onRawWhereChange: (v: string) => void;
  hasActiveFilter: boolean;
  wizardOpen: boolean;
  combinator: "and" | "or";
  onCombinatorChange: (v: "and" | "or") => void;
  drafts: FilterCondition[];
  columns: ResultColumn[];
  onAddDraft: () => void;
  onUpdateDraft: (idx: number, patch: Partial<FilterCondition>) => void;
  onRemoveDraft: (idx: number) => void;
  onApply: () => void;
  onClear: () => void;
}

/** Hybrid single-line SQL WHERE editor (with syntax highlighting & autocomplete) + expandable visual filter wizard. */
export function TableFilterBar(props: TableFilterBarProps) {
  let whereEditorRef: EditorRef | undefined;

  const buildWhereCompletions = (text: string, offset: number): EditorCompletionItem[] => {
    const before = text.slice(0, offset);
    const match = /[A-Za-z0-9_]*$/.exec(before);
    const prefix = (match?.[0] ?? "").toLowerCase();

    const colItems: EditorCompletionItem[] = props.columns
      .filter((col) => !prefix || col.name.toLowerCase().includes(prefix))
      .map((col) => ({
        label: col.name,
        insertText: col.name,
        kind: "field",
        detail: col.dataType,
      }));

    const kwItems: EditorCompletionItem[] = WHERE_KEYWORDS.filter(
      (kw) => !prefix || kw.label.toLowerCase().startsWith(prefix),
    ).map((kw) => ({
      label: kw.label,
      insertText: kw.insertText,
      kind: kw.kind,
      detail: kw.kind === "function" ? "SQL fn" : "SQL",
    }));

    return [...colItems, ...kwItems];
  };

  return (
    <View class="border-b border-hairline bg-surface-subtle/60 px-3 py-1.5">
      <View class="flex-row items-center gap-2">
        <Text class="font-mono text-[11px] font-semibold text-muted-foreground">WHERE</Text>
        <View
          class="h-6 flex-1 justify-center overflow-hidden border border-input bg-background px-1.5"
          style={{ borderRadius: 6, borderCurve: "continuous" }}
        >
          <CodeEditor
            ref={(r) => {
              whereEditorRef = r;
            }}
            value={props.rawWhere}
            language="sql"
            placeholder={t("grid.where_placeholder")}
            lineNumbers={false}
            folding={false}
            activeLine={false}
            indentGuides={false}
            scrollBeyondLastLine={false}
            minRows={1}
            maxRows={1}
            fontSize={12}
            lineHeight={22}
            completion
            completionTriggerCharacters={["."]}
            accessibilityLabel="WHERE clause"
            class="h-[22px] flex-1 bg-transparent"
            onChange={({ value }) => {
              // Pressing Enter when completion is closed inserts a newline; strip and apply filter.
              if (value.includes("\n") || value.includes("\r")) {
                const cleaned = value.replace(/[\r\n]+/g, " ").trim();
                whereEditorRef?.setValue(cleaned);
                props.onRawWhereChange(cleaned);
                props.onApply();
                return;
              }
              props.onRawWhereChange(value);
            }}
            onCompletionRequest={(req) => {
              if (!whereEditorRef) return;
              const items = buildWhereCompletions(props.rawWhere, req.offset);
              whereEditorRef.presentCompletions(req.id, items, false);
            }}
          />
        </View>
        <Button size="xs" variant="primary" label={t("grid.apply_filter")} onPress={props.onApply} />
        <If when={props.hasActiveFilter}>
          <Button size="xs" variant="ghost" label={t("grid.clear_filter")} onPress={props.onClear} />
        </If>
      </View>

      <If when={props.wizardOpen}>
        <View
          class="mt-2 gap-1.5 border border-border bg-background p-2"
          style={{ borderRadius: 8, borderCurve: "continuous" }}
        >
          <View class="flex-row items-center justify-between">
            <View class="flex-row items-center gap-2">
              <Text class="text-[11px] font-medium text-muted-foreground">
                {t("grid.filter_wizard")}
              </Text>
              <Select
                value={props.combinator}
                options={[
                  { value: "and", label: "Match ALL (AND)" },
                  { value: "or", label: "Match ANY (OR)" },
                ]}
                onChange={(v) => props.onCombinatorChange(v as "and" | "or")}
                accessibilityLabel="Filter combinator"
              />
            </View>
            <Button size="xs" variant="outline" icon="plus" label={t("grid.add_condition")} onPress={props.onAddDraft} />
          </View>

          <Each of={props.drafts} key={(_, idx) => String(idx)}>
            {(cond, idx) => (
              <View class="flex-row items-center gap-1.5">
                <Select
                  value={cond().column}
                  options={props.columns.map((c) => ({ value: c.name, label: c.name }))}
                  onChange={(col) => props.onUpdateDraft(idx(), { column: col ?? "" })}
                  accessibilityLabel="Filter column"
                />
                <Select
                  value={cond().operator}
                  options={FILTER_OPERATORS}
                  onChange={(op) => props.onUpdateDraft(idx(), { operator: op as FilterOperator })}
                  accessibilityLabel="Filter operator"
                />
                <If when={cond().operator !== "isNull" && cond().operator !== "isNotNull"}>
                  <TextInput
                    value={cond().value ?? ""}
                    onChange={(val) => props.onUpdateDraft(idx(), { value: val })}
                    onSubmit={props.onApply}
                    placeholder={t("common.value")}
                    monospace
                    class="flex-1"
                  />
                </If>
                <IconButton
                  icon="x"
                  size="xs"
                  accessibilityLabel={t("common.remove")}
                  onPress={() => props.onRemoveDraft(idx())}
                />
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
