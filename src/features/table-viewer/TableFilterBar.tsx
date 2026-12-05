import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Button, IconButton, Select, TextInput } from "../../components";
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

/** Hybrid raw WHERE input + expandable visual filter condition builder. */
export function TableFilterBar(props: TableFilterBarProps) {
  return (
    <View class="border-b border-hairline bg-surface-subtle/60 px-3 py-1.5">
      <View class="flex-row items-center gap-2">
        <Text class="font-mono text-[11px] font-semibold text-muted-foreground">WHERE</Text>
        <TextInput
          value={props.rawWhere}
          onChange={props.onRawWhereChange}
          onSubmit={props.onApply}
          placeholder={t("grid.where_placeholder")}
          monospace
          class="flex-1"
        />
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
