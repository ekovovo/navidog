import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { AppTooltip, Button, IconButton, RefreshButton, Select, Separator } from "../../components";

const PAGE_SIZE_OPTIONS = [
  { value: "100", label: "100" },
  { value: "500", label: "500" },
  { value: "1000", label: "1000" },
  { value: "5000", label: "5000" },
];

export interface TableBottomBarProps {
  isView: boolean;
  selectedRowCount: number;
  pendingChangeCount: number;
  loading: boolean;
  applying: boolean;
  liveSqlPreview: string;
  page: number;
  pageSize: number;
  fromRow: number;
  toRow: number;
  totalRows: number | null;
  hasNextPage: boolean;
  elapsedMs: number | null;
  onAddRow: () => void;
  onDeleteSelected: () => void;
  onApplyChanges: () => void;
  onDiscardChanges: () => void;
  onPreviewSql: () => void;
  onRefresh: () => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onPageSizeChange: (size: number) => void;
}

/** Navicat-style bottom action bar: row CRUD, apply/discard, live SQL preview, and pagination. */
export function TableBottomBar(props: TableBottomBarProps) {
  return (
    <View class="h-10 flex-row items-center justify-between gap-2 border-t border-hairline bg-surface-subtle/90 px-2.5">
      {/* Left: Row actions (+, -, apply ✓, discard ✕, preview SQL, reload ↻) */}
      <View class="flex-row items-center gap-0.5">
        <If when={!props.isView}>
          <IconButton
            icon="plus"
            size="xs"
            accessibilityLabel={t("grid.add_row")}
            tooltip={t("grid.add_row")}
            onPress={props.onAddRow}
          />
          <IconButton
            icon="trash"
            size="xs"
            disabled={props.selectedRowCount === 0}
            accessibilityLabel={t("grid.delete_rows")}
            tooltip={t("grid.delete_rows")}
            onPress={props.onDeleteSelected}
          />
          <Separator vertical class="mx-1 h-3.5" />
          <IconButton
            icon="check"
            size="xs"
            disabled={props.pendingChangeCount === 0 || props.applying}
            accessibilityLabel={t("grid.apply_changes")}
            tooltip={t("grid.apply_changes")}
            onPress={props.onApplyChanges}
          />
          <IconButton
            icon="x"
            size="xs"
            disabled={props.pendingChangeCount === 0 || props.applying}
            accessibilityLabel={t("grid.discard_changes")}
            tooltip={t("grid.discard_changes")}
            onPress={props.onDiscardChanges}
          />
          <If when={props.pendingChangeCount > 0}>
            <Button
              size="xs"
              variant="ghost"
              label={`${t("common.preview_sql")} (${props.pendingChangeCount})`}
              onPress={props.onPreviewSql}
            />
          </If>
          <Separator vertical class="mx-1 h-3.5" />
        </If>
        <RefreshButton
          loading={props.loading || props.applying}
          size="xs"
          accessibilityLabel={t("common.refresh")}
          tooltip={t("common.refresh")}
          onPress={props.onRefresh}
        />
      </View>

      {/* Center: Live SQL preview */}
      <Text
        class="min-w-0 flex-1 truncate px-2 text-center font-mono text-[10.5px] text-muted-foreground"
        tooltip={props.liveSqlPreview ? <AppTooltip text={props.liveSqlPreview} mono /> : undefined}
      >
        {props.liveSqlPreview}
      </Text>

      {/* Right: Pagination + page size + elapsed time */}
      <View class="flex-row items-center gap-1.5">
        <IconButton
          icon="chevron-left"
          size="xs"
          disabled={props.page <= 1 || props.loading}
          accessibilityLabel={t("grid.prev_page")}
          onPress={props.onPrevPage}
        />
        <Text
          class="font-mono text-[11px] text-muted-foreground"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {props.totalRows != null
            ? t("grid.page_info", {
                page: props.page,
                from: props.fromRow,
                to: props.toRow,
                total: props.totalRows,
              })
            : t("grid.page_info_unknown", {
                page: props.page,
                from: props.fromRow,
                to: props.toRow,
              })}
        </Text>
        <IconButton
          icon="chevron-right"
          size="xs"
          disabled={!props.hasNextPage || props.loading}
          accessibilityLabel={t("grid.next_page")}
          onPress={props.onNextPage}
        />
        <Select
          size="xs"
          value={String(props.pageSize)}
          options={PAGE_SIZE_OPTIONS}
          onChange={(v) => props.onPageSizeChange(Number(v) || 1000)}
          accessibilityLabel="Page size"
        />
        <If when={props.elapsedMs != null}>
          <Text
            class="font-mono text-[10.5px] text-muted-foreground"
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {t("shell.status_elapsed", { ms: props.elapsedMs! })}
          </Text>
        </If>
      </View>
    </View>
  );
}
