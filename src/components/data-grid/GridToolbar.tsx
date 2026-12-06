import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import type { DataTableSelection } from "navidog-data-table";
import type { ResultColumn } from "../../lib/native";
import { Button } from "../Button";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "../Menu";
import { AppTooltip } from "../Overlay";
import type { CopyFormat } from "./gridUtils";

export interface GridToolbarProps {
  rowCount: number;
  columnCount: number;
  columns: ResultColumn[];
  selection: DataTableSelection | null;
  singleSelectedRow: number | null;
  rowDetailActive: boolean;
  editingCell: { row: number; col: number } | null;
  editable: boolean;
  canInspect: boolean;
  canPaste: boolean;
  onSetNull: (row: number, col: number) => void;
  onCancelEdit: () => void;
  onInspect: (row: number, col: number) => void;
  onOpenRowDetails: (row: number) => void;
  onPaste: () => void;
  onCopy: (format: CopyFormat) => void;
}

/** Compact strip above the DataTable showing active edit helpers or matrix dimensions + copy/paste actions. */
export function GridToolbar(props: GridToolbarProps) {
  return (
    <View class="h-7 flex-row items-center justify-between gap-2 border-b border-hairline bg-surface-subtle/60 px-2.5">
      <View class="min-w-0 flex-1 flex-row items-center gap-2 overflow-hidden">
        <If when={!props.editingCell}>
          <View class="min-w-0 flex-1 flex-row items-center gap-2 overflow-hidden">
            <Text
              class="shrink-0 font-mono text-[11px] text-muted-foreground"
              style={{ fontVariant: ["tabular-nums"] }}
            >
              {props.rowCount} × {props.columnCount}
            </Text>
            <If when={props.selection?.row == null && props.selection?.column != null}>
              <Text
                class="min-w-0 flex-1 truncate font-mono text-[11px] font-medium text-primary"
                tooltip={
                  props.columns[props.selection!.column!]?.name ? (
                    <AppTooltip
                      text={props.columns[props.selection!.column!]!.name}
                      mono
                    />
                  ) : undefined
                }
              >
                · {props.columns[props.selection!.column!]?.name ?? ""}
              </Text>
            </If>
          </View>
        </If>
        <If when={props.editingCell}>
          {(ed) => {
            const label = () => `Row ${ed().row + 1} · ${props.columns[ed().col]?.name ?? ""}`;
            return (
              <View class="min-w-0 flex-1 flex-row items-center gap-1.5 overflow-hidden">
                <Text
                  class="min-w-0 shrink truncate font-mono text-[11px] text-muted-foreground"
                  tooltip={<AppTooltip text={label()} mono />}
                >
                  {label()}
                </Text>
                <Button
                  size="xs"
                  variant="outline"
                  label={t("grid.set_null")}
                  onPress={() => props.onSetNull(ed().row, ed().col)}
                />
                <Button
                  size="xs"
                  variant="ghost"
                  label={t("common.cancel")}
                  onPress={props.onCancelEdit}
                />
              </View>
            );
          }}
        </If>
      </View>

      <View class="flex-row items-center gap-1">
        <If when={props.canInspect && props.selection?.row != null && props.selection?.column != null}>
          <Button
            size="xs"
            variant="ghost"
            icon="eye"
            label={t("grid.value_drawer_title")}
            onPress={() => {
              if (props.selection?.row != null && props.selection.column != null) {
                props.onInspect(props.selection.row, props.selection.column);
              }
            }}
          />
        </If>
        <If when={props.singleSelectedRow !== null}>
          <Button
            size="xs"
            variant={props.rowDetailActive ? "secondary" : "ghost"}
            icon="file-text"
            label={t("grid.row_details")}
            onPress={() => {
              if (props.singleSelectedRow !== null) {
                props.onOpenRowDetails(props.singleSelectedRow);
              }
            }}
          />
        </If>
        <If when={props.editable && props.canPaste}>
          <Button
            size="xs"
            variant="ghost"
            label={t("common.paste")}
            onPress={props.onPaste}
          />
        </If>
        <DropdownMenu
          trigger={<Button size="xs" variant="ghost" icon="copy" label={t("common.copy")} />}
        >
          <DropdownMenuItem label={t("grid.copy_tsv")} onSelect={() => props.onCopy("tsv")} />
          <DropdownMenuItem label={t("grid.copy_csv")} onSelect={() => props.onCopy("csv")} />
          <DropdownMenuItem label={t("grid.copy_json")} onSelect={() => props.onCopy("json")} />
          <DropdownMenuSeparator />
          <DropdownMenuItem label={t("grid.copy_insert")} onSelect={() => props.onCopy("insert")} />
        </DropdownMenu>
      </View>
    </View>
  );
}
