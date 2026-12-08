import { Clipboard, effect, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  AppTooltip,
  Badge,
  Button,
  CodeEditor,
  Icon,
  IconButton,
  LoadingIndicator,
  LoadingOverlay,
  Tabs,
  TextInput,
  type IconName,
} from "../../components";
import { classifyColumnType } from "../../components/data-grid/gridUtils";
import { type CellValue, type ResultColumn } from "../../lib/native";
import {
  connectedStatus,
  ensureInspectorDdlLoaded,
  getConnectionById,
  inspectorActiveTab,
  inspectorTarget,
  rowDetailTarget,
  type InspectorTabId,
} from "../../stores/connections";

function iconForTarget(kind: string): IconName {
  switch (kind) {
    case "connection":
      return "database";
    case "view":
      return "eye";
    case "function":
      return "code";
    case "trigger":
      return "zap";
    default:
      return "table";
  }
}

export function InspectorPanel() {
  const copied = signal(false);
  const ddlWrap = signal(true);

  const target = () => inspectorTarget();
  const rowDetail = () => rowDetailTarget();
  const conn = () => getConnectionById(target()?.connectionId);
  const status = () =>
    target()?.connectionId ? connectedStatus()[target()!.connectionId] : undefined;

  const effectiveTab = (): InspectorTabId => {
    const cur = inspectorActiveTab();
    if (cur === "row" && rowDetail()) return "row";
    if (!target() && rowDetail()) return "row";
    return cur === "row" ? "general" : cur;
  };

  // Fetch DDL lazily only when the user views the DDL tab.
  effect(() => {
    if (effectiveTab() !== "ddl") return;
    const tItem = target();
    if (!tItem || tItem.kind === "connection" || tItem.kind === "database") return;
    if (!tItem.ddlLoaded && !tItem.ddlLoading && !tItem.ddlFailed) {
      void ensureInspectorDdlLoaded();
    }
  });

  const tabItems = () => {
    const items: Array<{ id: InspectorTabId; label: string }> = [];
    if (target()) {
      items.push(
        { id: "general", label: t("inspector.tab_general") },
        { id: "fields", label: t("inspector.tab_fields") },
        { id: "ddl", label: t("inspector.tab_ddl") },
      );
    }
    if (rowDetail()) {
      items.push({ id: "row", label: t("grid.row_details") });
    }
    return items;
  };

  const copyDdl = () => {
    const sql = target()?.ddl;
    if (!sql) return;
    void Clipboard.writeText(sql);
    copied.set(true);
    setTimeout(() => copied.set(false), 1400);
  };

  return (
    <View class="flex-1 bg-transparent">
      <If when={!target() && !rowDetail()}>
        <View class="flex-1 items-center justify-center gap-2 px-5">
          <Icon name="info" size={20} tone="muted-foreground" />
          <Text class="text-center text-xs text-muted-foreground">
            {t("inspector.empty")}
          </Text>
        </View>
      </If>

      <If when={Boolean(target() || rowDetail())}>
        <View class="flex-1">
          {/* Compact segmented switcher at top (Navicat style) */}
          <View class="border-b border-hairline px-2.5 py-1.5">
            <Tabs
              value={effectiveTab()}
              onChange={(v) => inspectorActiveTab.set(v as InspectorTabId)}
              items={tabItems()}
            />
          </View>

          {/* Row Details tab (Table Viewer single-row selection) */}
          <If when={effectiveTab() === "row" ? rowDetail() : null}>
            {(detail) => (
              <View class="flex-1">
                <View class="flex-row items-center gap-3 border-b border-hairline px-3.5 py-3">
                  <View
                    class="size-10 shrink-0 items-center justify-center bg-primary/15"
                    style={{ borderRadius: 9, borderCurve: "continuous" }}
                  >
                    <Icon name="file-text" size={18} tone="primary" />
                  </View>
                  <View class="min-w-0 flex-1 gap-0.5">
                    <View class="flex-row items-center gap-1.5">
                      <Text
                        class="truncate text-[13px] font-semibold text-foreground"
                        tooltip={<AppTooltip text={detail().tableName} />}
                      >
                        {detail().tableName}
                      </Text>
                      <Badge label={`#${detail().rowIndex + 1}`} tone="neutral" />
                    </View>
                    <Text
                      class="truncate font-mono text-[11px] text-muted-foreground"
                      tooltip={
                        [detail().connectionName, detail().database, detail().schema].filter(Boolean)
                          .length > 0 ? (
                          <AppTooltip
                            text={[detail().connectionName, detail().database, detail().schema]
                              .filter(Boolean)
                              .join(" · ")}
                            mono
                          />
                        ) : undefined
                      }
                    >
                      {[detail().connectionName, detail().database, detail().schema]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  </View>
                </View>

                <Scroll class="flex-1 px-2.5 py-2">
                  <View class="gap-2">
                    <Each of={detail().columns} key={(c, i) => `${c.name}:${i}`}>
                      {(col, idx) => (
                        <RowDetailField
                          rowKey={`${detail().tabId}:${detail().rowIndex}`}
                          column={col()}
                          cell={detail().values[idx()]}
                          text={detail().texts[idx()] ?? ""}
                          dirty={detail().dirtyColumns.has(idx())}
                          editable={detail().editable}
                          onEditText={(text) => detail().onEditText(idx(), text)}
                          onSetNull={() => detail().onEditCell(idx(), { type: "null" })}
                        />
                      )}
                    </Each>
                  </View>
                </Scroll>
              </View>
            )}
          </If>

          {/* Object Inspector tabs (General / Fields / DDL) */}
          <If when={effectiveTab() !== "row" ? target() : null}>
            {(item) => (
              <View class="flex-1">
                {/* Navicat-style prominent object hero header */}
                <View class="flex-row items-center gap-3 border-b border-hairline px-3.5 py-3">
                  <View
                    class="size-10 shrink-0 items-center justify-center bg-primary/15"
                    style={{ borderRadius: 9, borderCurve: "continuous" }}
                  >
                    <Icon name={iconForTarget(item().kind)} size={18} tone="primary" />
                  </View>
                  <View class="min-w-0 flex-1 gap-0.5">
                    <Text
                      class="truncate text-[13px] font-semibold text-foreground"
                      tooltip={<AppTooltip text={item().name} />}
                    >
                      {item().name}
                    </Text>
                    <Text
                      class="truncate font-mono text-[11px] text-muted-foreground"
                      tooltip={
                        [conn()?.name, item().database, item().schema].filter(Boolean).length > 0 ? (
                          <AppTooltip
                            text={[conn()?.name, item().database, item().schema]
                              .filter(Boolean)
                              .join(" · ")}
                            mono
                          />
                        ) : undefined
                      }
                    >
                      {[conn()?.name, item().database, item().schema].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                  <If when={Boolean(item().loading)}>
                    <LoadingIndicator />
                  </If>
                </View>

                {/* General tab */}
                <If when={effectiveTab() === "general"}>
                  <If when={Boolean(item().loading) && !item().metadata && item().kind === "table"}>
                    <LoadingOverlay label={t("app.loading")} />
                  </If>
                  <If when={!item().loading || Boolean(item().metadata) || item().kind !== "table"}>
                    <Scroll class="flex-1 px-3.5 py-3">
                      <View class="gap-2.5">
                        <MetaRow label={t("inspector.prop_dialect")} value={item().dialect.toUpperCase()} />
                        <If when={status()?.version}>
                          {(ver) => <MetaRow label={t("inspector.prop_version")} value={ver()} mono />}
                        </If>
                        <If when={item().metadata?.engine || item().summary?.engine}>
                          {(eng) => <MetaRow label={t("inspector.prop_engine")} value={eng()} />}
                        </If>
                        <If when={item().summary?.rowCount != null}>
                          <MetaRow
                            label={t("inspector.prop_rows")}
                            value={(item().summary?.rowCount ?? 0).toLocaleString()}
                            mono
                          />
                        </If>
                        <If when={item().metadata?.collation}>
                          {(col) => <MetaRow label={t("inspector.prop_collation")} value={col()} mono />}
                        </If>
                        <If when={item().metadata?.comment || item().summary?.comment}>
                          {(cmt) => <MetaRow label={t("inspector.prop_comment")} value={cmt()} />}
                        </If>
                        <If when={item().metadata}>
                          {(meta) => (
                            <>
                              <MetaRow label={t("designer.tab_columns")} value={String(meta().columns.length)} mono />
                              <MetaRow label={t("designer.tab_indexes")} value={String(meta().indexes.length)} mono />
                              <MetaRow label={t("designer.tab_foreign_keys")} value={String(meta().foreignKeys.length)} mono />
                            </>
                          )}
                        </If>
                      </View>
                    </Scroll>
                  </If>
                </If>

                {/* DDL tab */}
                <If when={effectiveTab() === "ddl"}>
                  <View class="flex-1">
                    <View class="flex-row items-center justify-between border-b border-hairline px-3 py-1">
                      <Text class="text-[11px] text-muted-foreground">{t("inspector.tab_ddl")}</Text>
                      <View class="flex-row items-center gap-0.5">
                        <IconButton
                          icon="wrap-text"
                          size="xs"
                          variant={ddlWrap() ? "secondary" : "ghost"}
                          accessibilityLabel={t("inspector.toggle_wrap")}
                          tooltip={t("inspector.toggle_wrap")}
                          onPress={() => ddlWrap.update((v) => !v)}
                        />
                        <IconButton
                          icon={copied() ? "check" : "copy"}
                          size="xs"
                          accessibilityLabel={t("inspector.copy_ddl")}
                          tooltip={t("inspector.copy_ddl")}
                          onPress={copyDdl}
                        />
                      </View>
                    </View>
                    <If when={Boolean(item().loading || item().ddlLoading) && !item().ddl}>
                      <LoadingOverlay label={t("app.loading")} />
                    </If>
                    <If when={item().ddl}>
                      {(sql) => (
                        <CodeEditor
                          value={sql()}
                          language="sql"
                          readOnly
                          lineNumbers={false}
                          softWrap={ddlWrap()}
                          class="flex-1"
                        />
                      )}
                    </If>
                    <If when={!item().loading && !item().ddlLoading && !item().ddl}>
                      <View class="flex-1 items-center justify-center px-4">
                        <Text class="text-xs text-muted-foreground">
                          {t("inspector.no_ddl")}
                        </Text>
                      </View>
                    </If>
                  </View>
                </If>

                {/* Fields tab */}
                <If when={effectiveTab() === "fields"}>
                  <If when={Boolean(item().loading) && !item().metadata}>
                    <LoadingOverlay label={t("app.loading")} />
                  </If>
                  <If when={!item().loading || Boolean(item().metadata)}>
                    <Scroll class="flex-1 px-2.5 py-2">
                      <If when={(item().metadata?.columns.length ?? 0) > 0}>
                        <View class="gap-1.5">
                          <Each of={item().metadata?.columns ?? []} key={(c) => c.name}>
                            {(col) => (
                              <View
                                class="border border-hairline bg-card/80 px-2.5 py-1.5"
                                style={{ borderRadius: 7, borderCurve: "continuous" }}
                              >
                                <View class="flex-row items-center justify-between gap-2">
                                  <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                                    <Text
                                      class="truncate text-xs font-medium text-foreground"
                                      tooltip={<AppTooltip text={col().name} mono />}
                                    >
                                      {col().name}
                                    </Text>
                                    <If when={col().primaryKey}>
                                      <Badge label="PK" tone="pk" />
                                    </If>
                                    <If when={!col().nullable}>
                                      <Badge label="NN" tone="neutral" />
                                    </If>
                                  </View>
                                  <Text
                                    class="max-w-28 shrink-0 truncate font-mono text-[11px] text-muted-foreground"
                                    tooltip={<AppTooltip text={col().dataType} mono />}
                                  >
                                    {col().dataType}
                                  </Text>
                                </View>
                                <If when={col().defaultValue || col().comment}>
                                  <Text
                                    class="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground"
                                    tooltip={
                                      <AppTooltip
                                        text={[
                                          col().defaultValue
                                            ? `DEFAULT ${col().defaultValue}`
                                            : null,
                                          col().comment,
                                        ]
                                          .filter(Boolean)
                                          .join(" · ")}
                                        mono
                                      />
                                    }
                                  >
                                    {[
                                      col().defaultValue ? `DEFAULT ${col().defaultValue}` : null,
                                      col().comment,
                                    ]
                                      .filter(Boolean)
                                      .join(" · ")}
                                  </Text>
                                </If>
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>
                      <If when={(item().metadata?.columns.length ?? 0) === 0}>
                        <View class="items-center justify-center py-8">
                          <Text class="text-xs text-muted-foreground">{t("common.no_results")}</Text>
                        </View>
                      </If>
                    </Scroll>
                  </If>
                </If>
              </View>
            )}
          </If>
        </View>
      </If>
    </View>
  );
}

function RowDetailField(props: {
  rowKey: string;
  column: ResultColumn;
  cell: CellValue | undefined;
  text: string;
  dirty: boolean;
  editable: boolean;
  onEditText: (text: string) => void;
  onSetNull: () => void;
}) {
  const isNull = () => !props.cell || props.cell.type === "null";
  const isBytes = () => props.cell?.type === "bytes";
  const cellDisplay = () => (isNull() ? "" : props.text);
  const typeVis = () => classifyColumnType(props.column.dataType);
  const draft = signal(cellDisplay());
  let lastRowKey = props.rowKey;

  // Keep draft synced when switching rows or when edited externally (grid edit / Set NULL / discard).
  effect(() => {
    const rk = props.rowKey;
    const ext = cellDisplay();
    if (rk !== lastRowKey) {
      lastRowKey = rk;
      draft.set(ext);
      return;
    }
    if (ext !== draft()) {
      draft.set(ext);
    }
  });

  const isMultiline = () => {
    const val = draft();
    return val.includes("\n") || val.length > 64 || typeVis().kind === "json";
  };

  return (
    <View
      class={`gap-1.5 border px-2.5 py-2 ${
        props.dirty ? "border-warning/60 bg-dirty/35" : "border-hairline bg-card/80"
      }`}
      style={{ borderRadius: 7, borderCurve: "continuous" }}
    >
      <View class="flex-row items-center justify-between gap-2">
        <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
          <Text
            class="truncate text-xs font-medium text-foreground"
            tooltip={<AppTooltip text={props.column.name} mono />}
          >
            {props.column.name}
          </Text>
          <If when={props.column.primaryKey}>
            <Badge label="PK" tone="pk" />
          </If>
          <If when={!props.column.primaryKey && props.column.foreignKey}>
            <Badge label="FK" tone="fk" />
          </If>
          <If when={!props.column.nullable}>
            <Badge label="NN" tone="neutral" />
          </If>
        </View>
        <View
          class="max-w-28 shrink-0 flex-row items-center gap-1 overflow-hidden"
          tooltip={<AppTooltip text={props.column.dataType} mono />}
        >
          <Icon name={typeVis().icon} size={10} class={typeVis().textClass} />
          <Text class={`truncate font-mono text-[10.5px] ${typeVis().textClass}`}>
            {props.column.dataType}
          </Text>
        </View>
      </View>

      <If when={Boolean(props.column.comment?.trim())}>
        <Text
          class="truncate text-[10.5px] text-muted-foreground"
          tooltip={<AppTooltip text={props.column.comment!.trim()} />}
        >
          {props.column.comment}
        </Text>
      </If>

      <If when={!props.editable || isBytes()}>
        <Text
          class={`font-mono text-xs ${
            isNull() ? "italic text-muted-foreground/70" : "text-foreground"
          }`}
        >
          {isNull() ? "NULL" : props.text}
        </Text>
      </If>

      <If when={props.editable && !isBytes()}>
        <View class="flex-row items-start gap-1">
          <TextInput
            value={draft()}
            size="xs"
            monospace
            multiline={isMultiline()}
            placeholder={isNull() ? "NULL" : undefined}
            accessibilityLabel={props.column.name}
            onChange={(val) => {
              draft.set(val);
              props.onEditText(val);
            }}
            class="flex-1"
          />
          <If when={!isNull()}>
            <Button
              size="xs"
              variant="ghost"
              label="NULL"
              onPress={() => {
                draft.set("");
                props.onSetNull();
              }}
            />
          </If>
        </View>
      </If>
    </View>
  );
}

function MetaRow(props: { label: string; value: string; mono?: boolean }) {
  return (
    <View class="gap-0.5">
      <Text class="text-[11px] text-muted-foreground">{props.label}</Text>
      <Text class={`text-xs font-medium text-foreground ${props.mono ? "font-mono" : ""}`}>
        {props.value}
      </Text>
    </View>
  );
}
